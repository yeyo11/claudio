// End-to-end suite: boots an ISOLATED wrapper (temp config/workspace/data dirs, built UI) and
// drives it with headless Chrome. It never touches the real ~/.claude.
//   pnpm build && pnpm e2e              all specs
//   pnpm e2e config palette             only some
//   E2E_LIVE=1 pnpm e2e chat            specs that talk to Claude (needs a logged-in CLI; costs tokens)
// A hung run cannot outlive its limits: E2E_SPEC_TIMEOUT (ms, per spec; a spec may export `timeout`)
// and E2E_TIMEOUT (ms, whole run). A spec with a time in e2e/timings.json gets E2E_SPEC_TIMEOUT_FACTOR
// (3) times it instead, at least E2E_SPEC_TIMEOUT_MIN (60 s) and never more than it declared; 0 turns
// that off, and a spec that exports `fixedTimeout = true` (saying why) keeps its own. With
// E2E_TIMEOUT_FACTOR set (CI), the run's limit is that factor times the seconds its specs should take
// plus E2E_TIMEOUT_MARGIN (90 s), when lower than E2E_TIMEOUT. The server and the browser are closed on every way out (end,
// failure, timeout, SIGINT/SIGTERM/SIGHUP, uncaught error), by the PID of what this run started.
// Those limits are timers of this process, so a parent watches it too (e2e/watchdog.mjs): every phase
// (server start, Chrome launch, server restart, each spec, teardown) is a `- HH:MM:SS +Ns <phase>:
// started` line in the log and an event to the parent, which stops and names a phase that outlives
// its limit, an event loop that stops turning, a machine running out of memory, or a run past
// E2E_TIMEOUT that did not stop itself.
// E2E_CPU_THROTTLE=N slows every tab's CPU N times (Chrome's own throttling), to meet a wait that
// fails only under load on a machine that is idle.
// E2E_SPECS_DIR runs the specs of another directory (the harness's own test uses it); E2E_KEEP=1
// keeps the temporary sandbox for inspection.
// A spec that exports `fakeCli = true` runs against the fake `claude` of e2e/fake-cli instead of the
// real one: the server is restarted with it first on PATH, and those specs run after every other,
// so a spec that did not ask never sees it. See e2e/fake-cli/README.md.
// Claudio's own release check never reaches GitHub: CLAUDIO_RELEASES_URL points at a fixture served
// here, whose tag a spec sets through `releases.set(tag)`. The daily check is off, so only a spec
// that presses Check for updates (or posts /system/release/check) learns of a release.
// Shards: E2E_SHARD=k/N runs only shard k of N (1-based) in this process, which is what each CI
// matrix job does; with E2E_SHARDS=M beside it, the job splits its shard again into M parts run side
// by side (E2E_SUBSHARD=j/M, set by the parent, tells a part which), as CI does with 2.
// E2E_SHARDS=N alone runs all N at once as children, each with its own sandbox, port and
// Chrome, and prints one report in the order a single run would (default: one shard per two cores,
// at most 4, never more than there are groups; E2E_PORT, when set, is the first of N ports). The
// split is greedy longest-first over e2e/timings.json (seconds per spec, checked in so every CI job
// computes the same split; a spec missing from it weighs the median). fakeCli specs spread over the
// shards like any other, and each shard runs its own last, behind one restart of its server. See
// e2e/shards.mjs. E2E_TIMINGS=<file> writes the seconds of each spec that passed there as JSON, the
// way e2e/timings.json holds them; CI uploads it from every shard (e2e/timings-update.mjs).
// Collaborators (docs/plans/collaborators.md, C4): a spec that exports `peers = ['ben', …]` gets one
// more wrapper per name, each with a sandbox, a port and a fake `claude` of its own, started before
// it and stopped after it; its context gains `peers.<name>` (`api`, `dirs`, `fakeCli`, `baseUrl`,
// `page`, the same browser tab with `goto` aimed at that wrapper, `openTab()`, a tab of its own at
// that wrapper, for a page that must stay loaded while another install acts (its console errors fail
// the spec, it is captured on a failure and closed after the spec), and `restart()`, which starts its
// server again on the same port and directories). Every spec's context also has `capture(label)`,
// the failure screenshots taken now (from a spec's `catch`, before its cleanup changes the page), and
// `serverLog(pattern?)`, the stderr lines every server wrote during the spec. Every wrapper of a run binds
// its iroh endpoint on the minimal preset to a fixed loopback port (CLAUDIO_COLLAB_PRESET,
// CLAUDIO_COLLAB_BIND): no relay and no discovery, so installs reach each other by their loopback
// tickets and the suite needs no network, and an invite stays good across a turn off and on.
// Servers (docs/plans/claudio-servers.md §12.3): a spec that exports `peerEnv = { remote: env }` (or a
// function `({ freePort }) => env`, sync or async, per name) starts that peer with those variables on top
// of its own, which is how a peer becomes a guarded remote (CLAUDIO_AUTH_MODE=token with its
// CLAUDIO_AUTH_TOKEN, and its LAN listener, CLAUDIO_LAN=on on a free CLAUDIO_LAN_PORT). It reads them back
// as `peer.env`, its `api` carries the token as a bearer when it has one, and `stop()` / `start()` take
// its server down and bring it back on the same port and directories (`restart()` is both).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { availableParallelism, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './driver.mjs';
import { runShards } from './parallel.mjs';
import { freePort, killGroup } from './processes.mjs';
import { defaultShardCount, loadTimings, parseCount, parseShard, predictSeconds, runLimit, specLimit, splitSpecs } from './shards.mjs';
import { formatTable } from './timings.mjs';
import { createReporter, GRACE_MS, MIN_FREE_MEMORY, STALL_MS, supervise } from './watchdog.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const live = process.env.E2E_LIVE === '1';
// A run that hangs holds a browser and a server: both have a limit, and both are closed on the way out
function envMs(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!(Number(raw) > 0)) {
    console.error(`${name} must be a number of milliseconds greater than 0, got "${raw}"`);
    process.exit(2);
  }
  return Number(raw);
}
/** A number ≥ 0 from the environment; 0 or unset turns off what it scales */
function envFactor(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!(Number(raw) >= 0)) {
    console.error(`${name} must be a number of 0 or more, got "${raw}"`);
    process.exit(2);
  }
  return Number(raw);
}
const SPEC_LIMIT_MS = envMs('E2E_SPEC_TIMEOUT', 180_000);
const SPEC_FACTOR = envFactor('E2E_SPEC_TIMEOUT_FACTOR', 3);
const SPEC_MIN_MS = envMs('E2E_SPEC_TIMEOUT_MIN', 60_000);
const RUN_CAP_MS = envMs('E2E_TIMEOUT', 1_500_000);
const RUN_FACTOR = envFactor('E2E_TIMEOUT_FACTOR', 0);
const RUN_MARGIN_MS = envMs('E2E_TIMEOUT_MARGIN', 90_000);
const specsDir = process.env.E2E_SPECS_DIR ? resolve(process.env.E2E_SPECS_DIR) : join(here, 'specs');

// On a developer's machine the suite runs only as a Sluice job (docs/decisions/e2e-through-sluice.md):
// each run boots a server and a Chrome per shard as if it had the machine to itself, and a few agents
// doing that at once, outside any queue, froze the host. Sluice sets SLUICE_JOB in every job it
// runs, and admits a job only when the machine's budget has room for it. GitHub sets CI=true.
// E2E_ALLOW_LOCAL=1 is the owner's way to watch one spec here.
if (process.env.CI !== 'true' && !process.env.SLUICE_JOB && process.env.E2E_ALLOW_LOCAL !== '1') {
  console.error(
    [
      'The e2e suite runs through Sluice on this machine, and on GitHub Actions in CI.',
      '  verify, gates ["e2e"]                         the whole suite, queued and cached (Sluice MCP tool)',
      '  verify, gates ["e2e"], extra_args ["config"]   only some specs (the same prefixes `pnpm e2e` takes)',
      '  sluice run e2e -v -- config palette           the same, from a terminal',
      'See .claude/skills/run-e2e/SKILL.md.',
      'E2E_ALLOW_LOCAL=1 runs it here outside the queue; it is for a person debugging one spec, never for an agent.',
    ].join('\n'),
  );
  process.exit(2);
}

if (!existsSync(join(root, 'apps/web/dist/index.html'))) {
  console.error('apps/web/dist is missing: run `pnpm build` first.');
  process.exit(2);
}

const wanted = process.argv.slice(2);
const allSpecs = readdirSync(specsDir)
  .filter((f) => f.endsWith('.spec.mjs'))
  .filter((f) => wanted.length === 0 || wanted.some((w) => f.startsWith(w)))
  .sort();
// Loaded up front, to know which want the fake CLI: those run last, behind one restart of the server,
// and they are the one group the split keeps together
const allLoaded = [];
for (const file of allSpecs) {
  try {
    allLoaded.push({ file, spec: await import(join(specsDir, file)) });
  } catch (error) {
    allLoaded.push({ file, error });
  }
}
const wantsFake = (entry) => entry.spec?.fakeCli === true;
const entries = allLoaded.map((e) => ({ file: e.file, fake: wantsFake(e) }));
const timings = loadTimings(resolve(specsDir, '..', 'timings.json'));

const shardText = process.env.E2E_SHARD;
const shard = shardText ? parseShard(shardText) : null;
if (shardText && !shard) {
  console.error(`E2E_SHARD must be k/N with 1 ≤ k ≤ N, got "${shardText}"`);
  process.exit(2);
}
const countText = process.env.E2E_SHARDS;
if (countText && !parseCount(countText)) {
  console.error(`E2E_SHARDS must be a whole number of 1 or more, got "${countText}"`);
  process.exit(2);
}
// Set only by a parent that split its CI shard into parts (below), never by a person
const subText = process.env.E2E_SUBSHARD;
const sub = subText ? parseShard(subText) : null;
if (subText && (!sub || !shard)) {
  console.error(`E2E_SUBSHARD must be j/M beside an E2E_SHARD, got "${subText}"`);
  process.exit(2);
}
/** The entries of the files of `split`'s part `index` (1-based) */
const pick = (pool, split, index) => {
  const files = new Set(split[index - 1]?.files);
  return pool.filter((e) => files.has(e.file));
};
// This process's specs: the CI job's shard of the suite, then its part of that shard. Both splits
// depend only on the files and the table, so every process computes the same ones
let pool = entries;
if (shard) pool = pick(pool, splitSpecs(pool, timings, shard.count), shard.index);
if (sub) pool = pick(pool, splitSpecs(pool, timings, sub.count), sub.index);

/** The run's limit for these files, and how it was reached, for the log and the message that stops it */
function limitFor(files) {
  const predicted = predictSeconds(files, timings);
  const limit = runLimit({ capMs: RUN_CAP_MS, predictedSeconds: predicted, factor: RUN_FACTOR, marginMs: RUN_MARGIN_MS });
  const how = limit.derived
    ? `${RUN_FACTOR} × ${Math.round(predicted)} s predicted + ${RUN_MARGIN_MS / 1000} s (E2E_TIMEOUT_FACTOR, E2E_TIMEOUT_MARGIN)`
    : 'E2E_TIMEOUT';
  return { ...limit, how };
}

if (!sub) {
  // Without a shard the whole suite splits by the machine's cores; a CI shard splits only when asked
  const fallback = shard ? 1 : defaultShardCount(availableParallelism(), pool.length);
  const count = Math.max(1, Math.min(countText ? Number(countText) : fallback, pool.length));
  if (count > 1) {
    const order = [...pool.filter((e) => !e.fake), ...pool.filter((e) => e.fake)].map((e) => e.file);
    const basePort = process.env.E2E_PORT ? Number(process.env.E2E_PORT) : undefined;
    const shards = splitSpecs(pool, timings, count);
    // Each child stops itself at its own limit, and its watchdog GRACE_MS later; this one is for a
    // child that could do neither, so it comes after both
    const runLimitMs = Math.max(...shards.map((s) => limitFor(s.files).ms)) + GRACE_MS + 30_000;
    const childEnv = shard ? (k, n) => ({ E2E_SUBSHARD: `${k}/${n}` }) : (k, n) => ({ E2E_SHARD: `${k}/${n}` });
    process.exit(await runShards({ runner: fileURLToPath(import.meta.url), args: wanted, shards, order, basePort, runLimitMs, childEnv, label: shard ? 'part' : 'shard' }));
  }
}
const mine = new Set(pool.map((e) => e.file));
const specs = allSpecs.filter((f) => mine.has(f));
const loaded = allLoaded.filter((e) => mine.has(e.file));
const RUN = limitFor(specs);
const RUN_LIMIT_MS = RUN.ms;

// The process that runs the specs is watched from a parent (e2e/watchdog.mjs): a hang that keeps this
// process's own timers from firing, or that sits outside all of them, is stopped and named from there.
// The parent runs this file again as its child, which knows itself by E2E_WATCHDOG_FD.
// E2E_WATCHDOG=off runs unwatched; E2E_STALL_TIMEOUT (ms) is how long the event loop may stand still;
// E2E_MIN_FREE_MEMORY (0 to 1, 0 turns it off) the share of memory below which, for 20 s, it stops the run.
if (!process.env.E2E_WATCHDOG_FD && process.env.E2E_WATCHDOG !== 'off') {
  const stallMs = envMs('E2E_STALL_TIMEOUT', STALL_MS);
  const memoryText = process.env.E2E_MIN_FREE_MEMORY;
  const minFreeMemory = memoryText ? Number(memoryText) : MIN_FREE_MEMORY;
  if (!(minFreeMemory >= 0 && minFreeMemory < 1)) {
    console.error(`E2E_MIN_FREE_MEMORY must be a share from 0 to below 1, got "${memoryText}"`);
    process.exit(2);
  }
  process.exit(await supervise({ runner: fileURLToPath(import.meta.url), args: wanted, runLimitMs: RUN_LIMIT_MS, stallMs, minFreeMemory, keep: process.env.E2E_KEEP === '1' }));
}
/** Phases on the log and to the watchdog; the beat tells it the event loop still turns */
const progress = createReporter();
setInterval(progress.beat, 1000).unref();

// Sluice may admit two e2e jobs at once (two worktrees, a budget with room): each takes a free port
const PORT = Number(process.env.E2E_PORT || (process.env.SLUICE_JOB ? await freePort('tcp') : 8809));
const baseUrl = `http://127.0.0.1:${PORT}`;

// GitHub's latest-release shape, reduced to the fields the check reads
const releases = {
  tag: 'v999.0.0',
  set(tag) {
    releases.tag = tag;
  },
  get url() {
    return `https://github.com/yeyo11/claudio/releases/tag/${releases.tag}`;
  },
};
const releaseFixture = createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ tag_name: releases.tag, html_url: releases.url, published_at: '2026-09-01T12:00:00Z', draft: false, prerelease: false }));
});
releaseFixture.listen(0, '127.0.0.1');
await once(releaseFixture, 'listening');
// It must not keep the run alive on its own; the process ending closes it
releaseFixture.unref();
const releasesUrl = `http://127.0.0.1:${releaseFixture.address().port}/repos/yeyo11/claudio/releases/latest`;

/** Collaborators on loopback only, at a UDP port the wrapper keeps for the whole run (see the header) */
const collabEnv = async () => ({ CLAUDIO_COLLAB_PRESET: 'minimal', CLAUDIO_COLLAB_BIND: `127.0.0.1:${await freePort('udp')}` });

const sandbox = mkdtempSync(join(tmpdir(), 'claudio-e2e-'));
progress.path(sandbox);
// The guard program every guarded run is armed with, bundled the way apps/api/scripts/bundle.mjs ships
// it and read-only, as the image and the packages install it. The server runs from source, where the
// guard would be packages/core/src/guards/main.ts: under umask 002 a checkout leaves it group-writable,
// preflight refuses it (rightly), and every orchestration task failed with guard-unavailable before
// it ran. The suite tests the app, not the umask of the machine it was cloned on.
const guardEntry = join(sandbox, 'guard', 'guard.mjs');
createRequire(join(root, 'apps/api/package.json'))('esbuild').buildSync({
  entryPoints: [join(root, 'packages/core/src/guards/main.ts')],
  outfile: guardEntry,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: 'error',
});
chmodSync(guardEntry, 0o444);
// Specs seed transcripts and files straight into these directories; `guardEntry` is the guard the
// server runs, which a spec may make untrustworthy for a while
const dirs = {
  configDir: live ? null : join(sandbox, 'claude'),
  workspaceDir: join(sandbox, 'workspace'),
  dataDir: join(sandbox, 'data'),
  guardEntry,
};
// Without setup recorded as seen, the setup assistant stands in for the app on every page
// load, and no other spec could see the app. So the sandbox starts as a machine that finished that
// step (`setupSeen`); its one agent, Claude Code, is the fake CLI of e2e/fake-cli.
mkdirSync(dirs.dataDir, { recursive: true });
writeFileSync(join(dirs.dataDir, 'app-settings.json'), `${JSON.stringify({ setupSeen: true }, null, 2)}\n`);
// The code hosts are fakes too (e2e/fake-hosts), reached by the override in hosts.json: no real gh or
// glab on the machine changes what the Integrations and merge request specs see
writeFileSync(
  join(dirs.dataDir, 'hosts.json'),
  `${JSON.stringify({ hosts: { github: { enabled: true, binaryPath: join(here, 'fake-hosts', 'gh') }, gitlab: { enabled: true, binaryPath: join(here, 'fake-hosts', 'glab') } } }, null, 2)}\n`,
);
// YouTrack's program is a fake too (e2e/fake-trackers), reached by the override in trackers.json; the
// address and token stay unset, so a spec saves them like a person does
writeFileSync(
  join(dirs.dataDir, 'trackers.json'),
  `${JSON.stringify({ trackers: { youtrack: { enabled: true, binaryPath: join(here, 'fake-trackers', 'youtrack-app') } } }, null, 2)}\n`,
);
// glab lists the hosts it knows in its own config.yml: the sandbox has one, with gitlab.com and an
// account, so a real ~/.config/glab-cli never changes what the specs see
const glabConfigDir = join(sandbox, 'glab-config');
mkdirSync(glabConfigDir, { recursive: true });
writeFileSync(join(glabConfigDir, 'config.yml'), 'hosts:\n  gitlab.com:\n    user: tanuki\n');
const zdotdir = join(sandbox, 'zdotdir');
mkdirSync(zdotdir, { recursive: true });
// Empty, but present: with no startup file at all zsh starts its new-user wizard instead of a prompt
writeFileSync(join(zdotdir, '.zshrc'), '');
const env = {
  ...process.env,
  GLAB_CONFIG_DIR: glabConfigDir,
  PORT: String(PORT),
  HOST: '127.0.0.1',
  LOG_LEVEL: 'error',
  CLAUDIO_WORKSPACE_DIR: join(sandbox, 'workspace'),
  CLAUDIO_DATA_DIR: join(sandbox, 'data'),
  // The build this run is about, and not whatever the environment already pointed at. Inherited
  // from a shell that had it set — a desktop install exports it for its own packaged bundle — the
  // server serves that instead, and the suite reports on a build nobody asked it to look at. The
  // check above proves this directory exists; it is also the one every spec means.
  CLAUDIO_WEB_DIST: join(root, 'apps/web/dist'),
  // The bundled guard above, and never one the environment pointed at (a desktop install exports its own)
  CLAUDIO_GUARD_ENTRY: guardEntry,
  CLAUDIO_RELEASES_URL: releasesUrl,
  CLAUDIO_UPDATE_CHECK: 'off',
  // The Updates card offers the Docker commands, the one distribution a browser run can stand for
  CLAUDIO_DISTRIBUTION: 'docker',
  // ...and, with no authentication variable, makes an owner token on first start: the specs drive an open server
  CLAUDIO_AUTH_MODE: 'none',
  // ...which turns the tunnel off by default; the Remote access specs need it offered. No spec can
  // open a real one: the suite runs with authentication off, and the tunnel refuses to start then
  CLAUDIO_TUNNEL: 'on',
  // The tunnel's CLI is the core tests' fake, on a node file of the sandbox's own: the suite never
  // asks, let alone changes, the real Tailscale of the machine it runs on
  TAILSCALE_BIN: join(root, 'packages/core/test/fixtures/fake-tailscale.mjs'),
  FAKE_TAILSCALE_STATE: join(sandbox, 'tailscale-node.json'),
  // Where the fake gh, glab and YouTrack read their answers and write their calls. A child never
  // gets CLAUDIO_DATA_DIR (packages/shared/src/server-env.ts), so the fakes have their own name for it
  FAKE_STATE_DIR: join(sandbox, 'data'),
  // A terminal runs the machine's $SHELL as a login shell: with zsh it read the person's own ~/.zshrc,
  // and a framework there (oh-my-zsh's update question) held the prompt the terminal specs wait for.
  // An empty ZDOTDIR of the sandbox keeps the shell and drops the person's configuration
  ZDOTDIR: zdotdir,
  // Live specs need the real login; everything else runs against an empty config dir
  ...(live ? {} : { CLAUDE_CONFIG_DIR: join(sandbox, 'claude') }),
  ...(await collabEnv()),
};
// Claudio's MCP server runs from this checkout's source, never from a bundle the environment pointed
// at: a desktop install exports CLAUDIO_MCP_ENTRY for its own packaged server, which lacks the tools
// this build added, and a chat's call of one would read "unknown tool" instead of what the spec tests
delete env.CLAUDIO_MCP_ENTRY;
// The fake CLI's sandbox: the same directories, with the fake first on PATH. The config directory is
// always the sandbox's, live or not, since the fake has no login to need the real one. Health is
// checked every half second, so a signal reaches the page within a spec's patience.
// `scripts` is the fake's scripts file (CLAUDIO_FAKE_CLI_SCRIPTS): a spec writes it to script a turn it
// cannot type itself, such as the prompt an assistant run is started with. The fake reads it anew on
// every turn, and a missing file scripts nothing.
const fakeCli = { bin: join(here, 'fake-cli', 'claude'), log: join(sandbox, 'fake-cli.jsonl'), scripts: join(sandbox, 'fake-cli-scripts.json') };
const fakeEnv = {
  ...env,
  PATH: [join(here, 'fake-cli'), process.env.PATH].filter(Boolean).join(delimiter),
  CLAUDE_CONFIG_DIR: join(sandbox, 'claude'),
  CLAUDIO_HEALTH_INTERVAL_MS: '500',
  CLAUDIO_FAKE_CLI_LOG: fakeCli.log,
  CLAUDIO_FAKE_CLI_SCRIPTS: fakeCli.scripts,
  CLAUDIO_FAKE_CLI_HEARTBEAT_MS: '500',
  // By absolute path, not by PATH alone: the API puts the login shell's PATH first, and on a machine
  // with Claude Code in ~/.local/bin that found the real CLI, so every fakeCli spec talked to it and
  // ran out its time
  CLAUDE_BIN: join(here, 'fake-cli', 'claude'),
};

/**
 * What every server of the run (the main one and the peers, each line prefixed with its name) wrote
 * to stderr while the spec running now ran: a spec reads it through `serverLog()` to say why it failed,
 * which the shard's interleaved output does not. Null between specs.
 */
let specLog = null;
/** Splits a stream into lines for `specLog`; a line cut across two chunks is kept until it ends */
function specLogLines(prefix) {
  let partial = '';
  return (chunk) => {
    const lines = (partial + chunk).split('\n');
    partial = lines.pop() ?? '';
    if (specLog) for (const line of lines) if (line.trim()) specLog.push(`${prefix}${line}`);
  };
}

/** The server running now, and which CLI it was given */
let server = null;
let serverCli = null;
/** The last lines the server wrote to stderr: what a failed start is reported with */
let serverStderr = '';
const STDERR_TAIL_CHARS = 4000;
function startServer(cli) {
  // Its own process group: `pnpm`, `tsx` and the API are killed together, by the leader's PID
  const child = spawn('pnpm', ['--filter', '@claudio/api', 'start'], { cwd: root, env: cli === 'fake' ? fakeEnv : env, stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  serverStderr = '';
  const toSpecLog = specLogLines('');
  // Still shown as it comes, as when stderr was inherited; kept as well, so a start that fails can say why
  child.stderr.on('data', (chunk) => {
    process.stderr.write(chunk);
    if (server === child) serverStderr = (serverStderr + chunk).slice(-STDERR_TAIL_CHARS);
    toSpecLog(chunk);
  });
  child.on('error', () => {});
  progress.group(child.pid);
  server = child;
  serverCli = cli;
}
function stopServer() {
  // SIGTERM first: the API closes its database on it. Synchronous, so the port is free when it returns
  if (server) {
    killGroup(server.pid, { graceMs: 3000 });
    progress.ungroup(server.pid);
  }
  server = null;
}
// 'exit' is the one hook every way out passes through (the browser closes itself from its own
// handler, registered when it launches). The server goes first, then the sandbox it was using.
process.on('exit', () => {
  stopPeers();
  stopServer();
  if (process.env.E2E_KEEP !== '1') rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
});
const stop = (code, message) => {
  console.error(`\n${message}`);
  process.exit(code);
};
// A signal ends the process through 'exit'; 128 + the signal number is the shell's convention
for (const [signal, number] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]]) process.on(signal, () => stop(128 + number, `${signal}: stopping the e2e run`));
process.on('uncaughtException', (error) => stop(1, `the e2e run crashed: ${error?.stack ?? error}`));
process.on('unhandledRejection', (error) => stop(1, `the e2e run crashed on an unhandled rejection: ${error?.stack ?? error}`));
setTimeout(() => stop(1, `the e2e run exceeded ${RUN_LIMIT_MS / 1000}s (${RUN.how}) in ${progress.where()}: stopping it (set E2E_TIMEOUT to allow longer)`), RUN_LIMIT_MS).unref();
// On the record, so a run creeping toward its limit shows in CI logs before it fails one
console.log(`- run limit ${RUN_LIMIT_MS / 1000} s (${RUN.how})`);

/** Rejects when `work` outlives `ms`; the caller must not go on driving the browser afterwards. */
function within(work, ms, what) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000}s`)), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

// Generous on purpose: a loaded machine (CI running suites side by side, shards starting together)
// has taken well over 20 s to boot `pnpm`, `tsx` and the API. A server that died is reported at once.
const SERVER_START_LIMIT_MS = envMs('E2E_SERVER_START_TIMEOUT', 120_000);
// The same margin for Chrome, for the same reason; a Chrome that exits is reported at once (e2e/driver.mjs)
const CHROME_START_LIMIT_MS = envMs('E2E_CHROME_START_TIMEOUT', 120_000);
// The watchdog's limit of each phase is the runner's own plus these, so the runner fails a phase
// itself, with its own words, whenever its timers can: the watchdog acts only when they could not
const PHASE_MARGIN_MS = 15_000;
// After the port, each step bounded in e2e/driver.mjs: the first tab's target (15 s of retries of 10 s
// each), its DevTools socket (60 s) and the first DevTools call to fail (60 s)
const CHROME_CONNECT_MS = 150_000;
// Stopping a server: SIGTERM, up to 3 s, then SIGKILL and up to 2 s for the kernel
const SERVER_STOP_MS = 5_000;
const SPEC_OVERHEAD_MS = 120_000;
// Closing Chrome, writing the timings, stopping the servers and removing the sandbox
const TEARDOWN_LIMIT_MS = 60_000;

/**
 * Resolves once the API answers. `/api/health` is the probe because it is cheap and never measures
 * anything (`/api/system` may start a `claude` process), and it answers only after every route is
 * registered, since the server listens last. Its `ok` field speaks of the CLI's login, which the
 * sandbox does not have: any 200 means the server is ready.
 */
async function waitForServer(child = server, url = baseUrl, stderr = () => serverStderr) {
  // Already gone if it failed between the spawn and this call
  let exited = child.exitCode !== null || child.signalCode !== null ? { code: child.exitCode, signal: child.signalCode } : null;
  const onExit = (code, signal) => (exited = { code, signal });
  child.once('exit', onExit);
  const started = Date.now();
  try {
    while (Date.now() - started < SERVER_START_LIMIT_MS) {
      if (exited) {
        throw new Error(`the API exited before it answered (${exited.signal ?? `code ${exited.code}`}):\n${stderr().trim() || '(no stderr)'}`);
      }
      try {
        const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5000) });
        if (res.ok) return;
      } catch {
        // not up yet
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`the API did not answer /api/health within ${SERVER_START_LIMIT_MS / 1000}s (set E2E_SERVER_START_TIMEOUT to allow longer):\n${stderr().trim() || '(no stderr)'}`);
  } finally {
    child.off('exit', onExit);
  }
}

/** How the main server answers a cheap request now, or that it did not within a few seconds */
async function serverAnswers() {
  const started = Date.now();
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(SERVER_PROBE_MS) });
    return `GET /api/health answered ${res.status} in ${Date.now() - started} ms`;
  } catch (error) {
    return `GET /api/health did not answer (${error.name === 'TimeoutError' ? `nothing within ${SERVER_PROBE_MS / 1000} s` : error.message})`;
  }
}
const SERVER_PROBE_MS = 5000;

/** `headers` go on every call: a guarded peer's client carries its owner token */
function apiAt(url, headers = {}) {
  const client = {
    baseUrl: url,
    async request(method, path, body) {
      const res = await fetch(`${url}/api${path}`, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    get: (path) => client.request('GET', path),
    put: (path, body) => client.request('PUT', path, body),
    post: (path, body) => client.request('POST', path, body),
    del: (path) => client.request('DELETE', path),
  };
  return client;
}
const api = apiAt(baseUrl);

// ---------- peers: the other wrappers of a Collaborators spec ----------

/** The peers running now, by name; started for one spec and stopped after it */
const peers = new Map();
let peerRuns = 0;
const PEER_NAME = /^[a-z][a-z0-9-]{0,30}$/;
/** The tabs peers opened for the spec running now, by the name of the peer whose page each shows */
const peerTabs = [];

/** What the peers' own tabs logged as errors, emptied */
function takePeerTabErrors() {
  return peerTabs.flatMap(({ name, tab }) => tab.takeErrors().map((e) => `[${name}] ${e}`));
}

async function closePeerTabs() {
  for (const { tab } of peerTabs.splice(0)) await tab.close();
}

function stopPeers() {
  for (const peer of peers.values()) {
    if (!peer.child) continue;
    killGroup(peer.child.pid, { graceMs: 3000 });
    progress.ungroup(peer.child.pid);
  }
  peers.clear();
}

/**
 * One more wrapper, as the main one is made but always on the fake CLI: a peer is a teammate's
 * machine, and nothing a spec does there may reach the real `claude`. Each run of a spec gets fresh
 * directories, so no spec sees what an earlier one left on a peer.
 */
async function startPeer(name, page, browser, extraEnv = {}) {
  const home = join(sandbox, 'peers', `${name}-${++peerRuns}`);
  const peerDirs = { configDir: join(home, 'claude'), workspaceDir: join(home, 'workspace'), dataDir: join(home, 'data') };
  for (const dir of Object.values(peerDirs)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(peerDirs.dataDir, 'app-settings.json'), `${JSON.stringify({ setupSeen: true }, null, 2)}\n`);
  const port = await freePort('tcp');
  const url = `http://127.0.0.1:${port}`;
  const peerFake = { bin: fakeCli.bin, log: join(home, 'fake-cli.jsonl'), scripts: join(home, 'fake-cli-scripts.json') };
  // Kept for a restart: the same port, directories and iroh bind, so the peer comes back as itself
  const peerEnv = {
    ...fakeEnv,
    PORT: String(port),
    CLAUDIO_WORKSPACE_DIR: peerDirs.workspaceDir,
    CLAUDIO_DATA_DIR: peerDirs.dataDir,
    CLAUDE_CONFIG_DIR: peerDirs.configDir,
    CLAUDIO_FAKE_CLI_LOG: peerFake.log,
    CLAUDIO_FAKE_CLI_SCRIPTS: peerFake.scripts,
    FAKE_TAILSCALE_STATE: join(home, 'tailscale-node.json'),
    FAKE_STATE_DIR: peerDirs.dataDir,
    ...(await collabEnv()),
    // The spec's own variables go last: a guarded remote replaces the suite's auth mode `none`
    ...extraEnv,
  };
  const entry = { child: null };
  peers.set(name, entry);
  let stderr = '';
  const boot = async () => {
    const child = spawn('pnpm', ['--filter', '@claudio/api', 'start'], { cwd: root, env: peerEnv, stdio: ['ignore', 'ignore', 'pipe'], detached: true });
    stderr = '';
    const toSpecLog = specLogLines(`[${name}] `);
    child.stderr.on('data', (chunk) => {
      process.stderr.write(`[${name}] ${chunk}`);
      stderr = (stderr + chunk).slice(-STDERR_TAIL_CHARS);
      toSpecLog(chunk);
    });
    child.on('error', () => {});
    progress.group(child.pid);
    entry.child = child;
    await waitForServer(child, url, () => stderr);
  };
  await boot();
  const peerPage = Object.assign(Object.create(page), {
    baseUrl: url,
    // The same tab, sent to the peer's own origin: a person looking at a teammate's screen
    async goto(path, wait = 1200) {
      await page.eval(`location.assign(${JSON.stringify(`${url}${path}`)}); return true`);
      await page.sleep(wait);
    },
  });
  /**
   * Stops the peer's server: a machine that went off. SIGTERM first, as the main server: the API closes
   * its database, and the port is free on return.
   */
  const stop = () => killGroup(entry.child.pid, { graceMs: 3000 });
  /** Starts it again on what it left on disk, as itself: the same port, directories and iroh bind */
  const start = () => boot();
  /**
   * Stops the peer's server and starts it again on what it left on disk: a teammate's machine that
   * restarted. A spec changes those files in between (a vault lost, say) to see what the app makes of it.
   */
  const restart = async () => {
    stop();
    await start();
  };
  const openTab = async () => {
    const tab = await browser.openTab(url);
    peerTabs.push({ name, tab });
    return tab;
  };
  const token = extraEnv.CLAUDIO_AUTH_TOKEN;
  return { name, baseUrl: url, port, api: apiAt(url, token ? { authorization: `Bearer ${token}` } : {}), env: extraEnv, dirs: peerDirs, fakeCli: peerFake, page: peerPage, openTab, restart, stop, start };
}

async function startPeers(names, page, browser, envs = {}) {
  if (!Array.isArray(names) || names.some((n) => typeof n !== 'string' || !PEER_NAME.test(n)) || new Set(names).size !== names.length) {
    throw new Error(`\`peers\` must be distinct lower-case names, got ${JSON.stringify(names)}`);
  }
  const extra = async (name) => {
    const given = envs[name];
    return typeof given === 'function' ? await given({ freePort }) : (given ?? {});
  };
  const started = await Promise.all(names.map(async (name) => startPeer(name, page, browser, await extra(name))));
  return Object.fromEntries(started.map((peer) => [peer.name, peer]));
}

/** The main tab and every peer's own tab, as screenshots under E2E_SHOTS (nothing without it) */
async function captureFailure(name, page) {
  await page.shot(name).catch(() => {});
  for (const { name: peer, tab } of peerTabs) await tab.shot(`${name}-${peer}`).catch(() => {});
}

function check(condition, message) {
  if (!condition) throw new Error(`assertion failed: ${message}`);
}

const ordered = [...loaded.filter((e) => !wantsFake(e)), ...loaded.filter(wantsFake)];
const firstToRun = ordered.find((e) => !(e.spec?.live && !live));
const firstCli = firstToRun && wantsFake(firstToRun) ? 'fake' : 'real';
progress.phase(`server start (${firstCli} CLI)`, SERVER_START_LIMIT_MS + PHASE_MARGIN_MS);
startServer(firstCli);

let failed = 0;
const failedFiles = [];
// Seconds of every spec that passed, for E2E_TIMINGS
const measured = {};
let browser;
try {
  await waitForServer();
  progress.phase('Chrome launch', CHROME_START_LIMIT_MS + CHROME_CONNECT_MS);
  // Chrome chooses its debugging port, so a second suite can run beside this one given its own E2E_PORT
  browser = await launch({
    baseUrl,
    port: Number(process.env.E2E_CDP_PORT ?? 0),
    shotsDir: process.env.E2E_SHOTS,
    startLimitMs: CHROME_START_LIMIT_MS,
    onSpawn: ({ pid, profile }) => {
      progress.group(pid);
      progress.path(profile);
    },
  });
  progress.end();
  // On the record, so a start creeping toward its limit shows in CI logs before it fails one
  console.log(`- Chrome answered on its debugging port in ${(browser.startMs / 1000).toFixed(1)} s`);
  for (const { file, spec, error } of ordered) {
    if (error) {
      failed++;
      failedFiles.push(file);
      console.log(`✗ ${file}\n  could not be loaded: ${error.message}`);
      continue;
    }
    if (spec.live && !live) {
      console.log(`- ${file} (skipped: set E2E_LIVE=1)`);
      continue;
    }
    const cli = wantsFake({ spec }) ? 'fake' : 'real';
    if (cli !== serverCli) {
      console.log(`- restarting the server with the ${cli === 'fake' ? 'fake CLI (e2e/fake-cli)' : 'real CLI'}`);
      progress.phase(`server restart (${cli} CLI)`, SERVER_STOP_MS + SERVER_START_LIMIT_MS + PHASE_MARGIN_MS);
      stopServer();
      startServer(cli);
      await waitForServer();
      progress.end();
    }
    const started = Date.now();
    // A spec with a lot to scan says so with `export const timeout`; one with a recorded time is held
    // to a multiple of it, so a hang fails in minutes rather than at a ceiling no run comes near.
    // A live spec's time in the table is its skip, so it keeps what it declared
    const declared = spec.timeout ?? SPEC_LIMIT_MS;
    const { ms: limit, derived } = specLimit({ declaredMs: declared, recordedSeconds: timings[file], factor: spec.live || spec.fixedTimeout === true ? 0 : SPEC_FACTOR, minMs: SPEC_MIN_MS });
    // Its ✓ or ✗ line is the end of the phase. Besides the spec's own limit: the tab's reset before it,
    // its peers' start, and a failure's screenshots and cleanup after it
    progress.phase(`spec ${file}`, limit + SPEC_OVERHEAD_MS + (spec.peers !== undefined ? SERVER_START_LIMIT_MS : 0), { quiet: true });
    try {
      await browser.page.reset();
      browser.page.takeErrors();
      specLog = [];
      const context = cli === 'fake' ? { page: browser.page, api, check, dirs: { ...dirs, configDir: join(sandbox, 'claude') }, fakeCli, releases } : { page: browser.page, api, check, dirs, releases };
      // A spec's `finally` runs before the harness sees its error: one whose cleanup changes the page
      // captures it from its own `catch`, and says why with what the servers logged meanwhile
      context.capture = (label) => captureFailure(`FAILED-${file}-${label}`, browser.page);
      context.serverLog = (pattern) => (specLog ?? []).filter((line) => !pattern || pattern.test(line));
      if (spec.peers !== undefined) context.peers = await startPeers(spec.peers, browser.page, browser, spec.peerEnv);
      await within(spec.default(context), limit, file);
      const errors = [...browser.page.takeErrors(), ...takePeerTabErrors()];
      check(errors.length === 0, `console errors:\n  ${[...new Set(errors)].join('\n  ')}`);
      const seconds = Number(((Date.now() - started) / 1000).toFixed(1));
      measured[file] = seconds;
      console.log(`✓ ${file} (${seconds.toFixed(1)}s)`);
    } catch (error) {
      failed++;
      failedFiles.push(file);
      console.log(`✗ ${file}\n  ${error.message.replaceAll('\n', '\n  ')}`);
      const timedOut = error.message.endsWith(`took longer than ${limit / 1000}s`);
      if (timedOut && derived) console.log(`  its limit: ${SPEC_FACTOR} × its ${timings[file]} s in e2e/timings.json, at least ${SPEC_MIN_MS / 1000} s (E2E_SPEC_TIMEOUT_FACTOR, E2E_SPEC_TIMEOUT_MIN); it declares ${declared / 1000} s`);
      // A spec that failed on an assertion never reached the console check: what the page logged may be why
      const logged = [...browser.page.takeErrors(), ...takePeerTabErrors()];
      if (logged.length && !error.diagnosed) console.log(`  console errors:\n    ${[...new Set(logged)].join('\n    ').replaceAll('\n', '\n    ')}`);
      // A page left waiting on the API is told apart from one the API answered: is the server answering now?
      if (error.diagnosed) console.log(`  server: ${await serverAnswers()}`);
      await captureFailure(`FAILED-${file}`, browser.page);
      // A spec that timed out is still running in the background: the browser is not safe to reuse
      if (timedOut) {
        console.log('- stopping: the timed-out spec may still be driving the browser');
        break;
      }
    } finally {
      specLog = null;
      // Closed before their servers stop: a page whose server goes away under it is noise
      await closePeerTabs().catch(() => {});
      stopPeers();
    }
  }
} catch (error) {
  failed++;
  console.error(error.message);
} finally {
  // Its end is the process's: the 'exit' handlers stop the servers and remove the sandbox
  progress.phase('teardown', TEARDOWN_LIMIT_MS);
  // The 'exit' handlers would do it too; closing here keeps the browser from lingering while the summary prints
  browser?.close();
}
// CI uploads this from every shard, green or red, and e2e/timings-update.mjs folds it into
// e2e/timings.json: the split is only as good as that table, and it went stale once by hand
if (process.env.E2E_TIMINGS) {
  try {
    mkdirSync(dirname(resolve(process.env.E2E_TIMINGS)), { recursive: true });
    writeFileSync(process.env.E2E_TIMINGS, formatTable(measured));
  } catch (error) {
    console.log(`- could not write E2E_TIMINGS: ${error.message}`);
  }
}
// The failed files come last, so the tail of the output (all a fixer may be shown) names them
if (failedFiles.length) console.log(`\nfailed:\n${failedFiles.map((f) => `✗ ${f}`).join('\n')}`);
console.log(failed ? `${failedFiles.length ? '' : '\n'}${failed} spec(s) failed` : `\nall ${specs.length} spec file(s) passed`);
process.exit(failed ? 1 : 0);
