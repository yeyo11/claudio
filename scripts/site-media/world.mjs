// The invented world the site's clips are filmed in: Maya of Northwind Labs, her repositories
// harbor-api, lumen-web and atlas-docs, her chats, accounts and schedules. The same names and figures
// as scripts/record-media.mjs, which is a script with side effects on import (it makes its sandbox and
// records as soon as it is loaded), so its seed is followed here rather than imported.
//
// Nothing of the real ~/.claude: every directory lives in a sandbox this module creates and refuses
// to reuse, `claude` is the fake of e2e/fake-cli, and git commits carry an invented author.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { killGroup } from '../../e2e/processes.mjs';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** What the run must stop on its way out: the servers it started and the sandboxes it made. */
export const cleanup = { servers: new Set(), sandboxes: new Set(), keep: process.env.MEDIA_KEEP === '1' };
export function cleanUp() {
  for (const server of cleanup.servers) killGroup(server.pid, { graceMs: 3000 });
  cleanup.servers.clear();
  for (const dir of cleanup.sandboxes) {
    if (cleanup.keep) console.error(`sandbox kept at ${dir}`);
    else rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  cleanup.sandboxes.clear();
}

/**
 * Where sandboxes go: /tmp and not the process's TMPDIR, which may sit under a home directory whose
 * name would then be in frame (a chat's directory is). MEDIA_TMP moves it.
 */
const SANDBOX_ROOT = process.env.MEDIA_TMP ?? (existsSync('/tmp') ? '/tmp' : tmpdir());

/**
 * A fixed path, because it is in frame (a chat's directory, a project's): a random suffix would
 * change every recording. Made here and refused if it exists, so nothing of anyone else's is reused
 * or removed; a run killed with SIGKILL leaves it behind, and says so the next time.
 */
export function makeSandbox(name) {
  const sandbox = join(SANDBOX_ROOT, name);
  try {
    mkdirSync(sandbox);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`${sandbox} already exists: another recording is running, or one was killed before it could clean up. Remove it and try again.`);
  }
  cleanup.sandboxes.add(sandbox);
  return sandbox;
}

/** A world's sandbox goes when the world does, so the next language makes it afresh at the same path. */
export function releaseSandbox(dir) {
  cleanup.sandboxes.delete(dir);
  if (!cleanup.keep) return rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  const kept = `${dir}-kept-${Date.now()}`;
  renameSync(dir, kept);
  console.error(`sandbox kept at ${kept}`);
}

export const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();

export async function until(condition, label, timeout = 30_000) {
  const end = Date.now() + timeout;
  let last = null;
  for (;;) {
    const value = await condition().catch((error) => ((last = error), null));
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${label}${last ? ` (last: ${last.message})` : ''}`);
    await sleep(250);
  }
}

/** The REST client of a wrapper; `token` when the wrapper asks for one. Throws on an error status. */
export function apiAt(url, token = null) {
  const request = async (method, path, body) => {
    const headers = { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) };
    const res = await fetch(`${url}/api${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  return {
    url,
    get: (path) => request('GET', path),
    post: (path, body = {}) => request('POST', path, body),
    put: (path, body) => request('PUT', path, body),
    patch: (path, body) => request('PATCH', path, body),
    del: (path) => request('DELETE', path),
  };
}

/**
 * The bundled guard every worker is armed with, read-only the way e2e/run.mjs makes it: run from
 * source it is group-writable under umask 002, and the preflight refuses it.
 */
export function buildGuard(sandbox) {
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
  return guardEntry;
}

/**
 * One isolated wrapper's directories and environment. `extra` adds to it (the mesh daemon, a token);
 * the result's `start()` boots it with the UI just built and `stop()` takes it down.
 */
export function wrapper(sandbox, { name = 'main', port, extra = {} }) {
  const home = join(sandbox, name);
  const dirs = { home, config: join(home, 'claude'), workspace: join(sandbox, 'work'), data: join(home, 'data'), bin: join(home, 'bin') };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  const gitConfig = join(sandbox, 'gitconfig');
  if (!existsSync(gitConfig)) writeFileSync(gitConfig, '[user]\n\tname = Maya Lind\n\temail = maya@example.com\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n');
  const scriptsFile = join(home, 'fake-cli-scripts.json');
  // The fake CLI by a link in the sandbox: Settings shows the path of the CLI it runs, and the
  // checkout's path would put this machine's home directory in frame
  const cli = join(dirs.bin, 'claude');
  if (!existsSync(cli)) symlinkSync(join(root, 'e2e/fake-cli/claude'), cli);
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    LOG_LEVEL: 'error',
    PATH: [dirs.bin, process.env.PATH].filter(Boolean).join(delimiter),
    CLAUDE_CONFIG_DIR: dirs.config,
    CLAUDIO_WORKSPACE_DIR: dirs.workspace,
    CLAUDIO_DATA_DIR: dirs.data,
    CLAUDIO_WEB_DIST: join(root, 'apps/web/dist'),
    // By absolute path: the API puts the login shell's PATH first, which may hold a real claude
    CLAUDE_BIN: cli,
    CLAUDIO_HEALTH_INTERVAL_MS: '1000',
    CLAUDIO_FAKE_CLI_HEARTBEAT_MS: '1000',
    CLAUDIO_FAKE_CLI_SCRIPTS: scriptsFile,
    CLAUDIO_FAKE_CLI_LOG: join(home, 'fake-cli.jsonl'),
    CLAUDIO_FAKE_CLI_TURN_COST_USD: '0.18',
    CLAUDIO_FAKE_CLI_VERSION: '2.1.0',
    // Who each account is comes from its own fake-account.json (seedAccounts); this says only how it signed in
    CLAUDIO_FAKE_CLI_AUTH: JSON.stringify({ authMethod: 'claude.ai' }),
    // A Bash call names its command, as one the model wrote without a description: never the fake's "Run <command>"
    CLAUDIO_FAKE_CLI_NO_DESCRIPTION: '1',
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    TZ: 'UTC',
    CLAUDIO_UPDATE_CHECK: 'off',
    CLAUDIO_TUNNEL: 'off',
    CLAUDIO_LAN: 'off',
    ...extra,
  };
  for (const key of ['CLAUDIO_AUTH_TOKEN', 'CLAUDIO_MCP_ENTRY', 'CLAUDIO_API_URL', 'CLAUDIO_API_TOKEN', 'CLAUDIO_CHAT_ID']) if (!(key in extra)) delete env[key];
  writeFileSync(join(dirs.data, 'app-settings.json'), `${JSON.stringify({ setupSeen: true }, null, 2)}\n`);
  const url = `http://127.0.0.1:${port}`;
  const scripts = {};
  const self = {
    name,
    url,
    dirs,
    env,
    scripts,
    scriptsFile,
    api: apiAt(url, extra.CLAUDIO_AUTH_TOKEN ?? null),
    /** Lines the fake CLI plays instead of calling a model, keyed by a text its prompt contains */
    script(key, lines) {
      scripts[key] = Array.isArray(lines) ? lines.join('\n') : lines;
      writeFileSync(scriptsFile, JSON.stringify(scripts, null, 2));
    },
    process: null,
    async start() {
      writeFileSync(scriptsFile, JSON.stringify(scripts, null, 2));
      const child = spawn('pnpm', ['--filter', '@claudio/api', 'start'], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'], detached: true });
      child.on('error', () => {});
      child.stderr.on('data', (chunk) => {
        if (process.env.MEDIA_VERBOSE === '1') process.stderr.write(`[${name}] ${chunk}`);
      });
      cleanup.servers.add(child);
      self.process = child;
      // Any answer is a server up: under token auth an unsigned request is answered 401
      await until(async () => (await fetch(`${url}/api/system`)).status < 500, `the ${name} wrapper to start`, 90_000);
    },
    async stop() {
      if (!self.process) return;
      killGroup(self.process.pid, { graceMs: 3000 });
      cleanup.servers.delete(self.process);
      self.process = null;
      await until(async () => !(await fetch(`${url}/api/system`).then(() => true, () => false)), `the ${name} wrapper to stop`, 30_000);
    },
  };
  return self;
}

export function git(cwd, env, ...args) {
  const res = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} in ${cwd}: ${res.stderr}`);
  return res.stdout.trim();
}

/** A small repository with a history, so a worktree has something to branch from and a diff has a base. */
export function repository(dir, env, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, env, 'init', '-q', '-b', 'main');
  git(dir, env, 'add', '-A');
  git(dir, env, 'commit', '-q', '-m', 'Initial import');
  return dir;
}

export const HARBOR = {
  'package.json': `${JSON.stringify({ name: 'harbor-api', version: '1.8.0', type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  'README.md': '# harbor-api\n\nOrders and shipments for the Harbor storefront.\n',
  'src/server.js': "import { createServer } from 'node:http';\nimport { orders } from './routes/orders.js';\n\nexport const server = createServer((req, res) => orders(req, res));\n",
  'src/routes/orders.js':
    "const ORDERS = [{ id: 'ord_1', total: 42 }, { id: 'ord_2', total: 17 }];\n\nexport function list() {\n  return ORDERS;\n}\n\nexport function orders(req, res) {\n  res.setHeader('content-type', 'application/json');\n  res.end(JSON.stringify(list()));\n}\n",
  'test/orders.test.js': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { list } from '../src/routes/orders.js';\n\ntest('lists the orders', () => {\n  assert.equal(list().length, 2);\n});\n",
};
export const LUMEN = {
  'package.json': `${JSON.stringify({ name: 'lumen-web', version: '0.9.2', private: true }, null, 2)}\n`,
  'README.md': '# lumen-web\n\nThe Harbor storefront.\n',
  'src/theme.css': ':root {\n  --accent: #e8743b;\n}\n',
};
export const ATLAS = { 'README.md': '# atlas-docs\n\nGuides and the API reference.\n', 'guides/getting-started.md': '# Getting started\n' };

/**
 * The three accounts in frame, as one team's logins. `now` is where the five-hour window stands,
 * `week` the seven-day one: one account near its limit, two with room.
 */
export const ACCOUNTS = [
  { id: 'default', alias: null, email: 'maya@northwind.dev', organization: 'Northwind Labs', plan: 'team', now: 82, resetsInHours: 1.3, perHour: 22, week: 46 },
  { id: 'acc-demo-ops', alias: 'ops', email: 'ops@northwind.dev', organization: 'Northwind Labs', plan: 'team', now: 12, resetsInHours: 3.6, perHour: 8, week: 27 },
  { id: 'acc-demo-side', alias: null, email: 'maya.side@fastmail.dev', organization: null, plan: 'pro', now: 3, resetsInHours: 4.8, perHour: 3, week: 64 },
];

/**
 * accounts.json and each account's usage where the CLI caches it, BEFORE the server starts: it reads
 * that cache at boot. `extra` adds token accounts (a fake token the fake CLI reads as limited).
 */
export function seedAccounts(w, { tokenAccounts = [] } = {}) {
  const identity = (a) => ({ signedIn: true, email: a.email, organization: a.organization, plan: a.plan });
  const doc = {
    settings: { rotateOnLimit: true, threshold: 90, hysteresis: 10, cooldownSeconds: 300, strategy: 'least-used' },
    default: { enabled: true, alias: null, identity: identity(ACCOUNTS[0]) },
    accounts: [...ACCOUNTS.slice(1).map((a) => ({ id: a.id, kind: 'login', alias: a.alias, enabled: true, links: [], identity: identity(a) })), ...tokenAccounts],
    policies: [],
  };
  writeFileSync(join(w.dirs.data, 'accounts.json'), `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  for (const account of ACCOUNTS) {
    const dir = account.id === 'default' ? w.dirs.config : join(w.dirs.data, 'accounts', account.id);
    mkdirSync(dir, { recursive: true });
    const window = (pct, hours) => ({ utilization: pct, resets_at: new Date(Date.now() + hours * 3_600_000).toISOString() });
    const cache = { cachedUsageUtilization: { fetchedAtMs: Date.now(), utilization: { five_hour: window(account.now, account.resetsInHours), seven_day: window(account.week, 76) } } };
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ ...cache, oauthAccount: { emailAddress: account.email, organizationName: account.organization } }));
  }
}

/** A day of five-hour readings per account: each window climbs and drops back at its reset. */
export function seedUsageHistory(w) {
  const db = new DatabaseSync(join(w.dirs.data, 'wrapper.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const insert = db.prepare('INSERT OR IGNORE INTO usage_history (account, window, at, pct) VALUES (?, ?, ?, ?)');
  const WINDOW = 300;
  const busier = [1, 0.7, 1.1, 0.45, 0.9];
  for (const { id, now, resetsInHours, perHour } of ACCOUNTS) {
    const into = WINDOW - resetsInHours * 60;
    for (let ago = 24 * 60; ago >= 0; ago -= 15) {
      const at = into - ago;
      const windows = Math.floor(at / WINDOW);
      const minute = at - windows * WINDOW;
      const pct = windows === 0 ? (now * minute) / into : Math.min(100, (perHour * busier[Math.abs(windows) % busier.length] * minute) / 60);
      insert.run(id, 'five_hour', minutesAgo(ago), Math.round(pct * 10) / 10);
    }
  }
  db.close();
}

const projectKey = (path) => path.replace(/[^a-zA-Z0-9]/g, '-');
let uuidSeq = 0;
export const uuid = () => `7a1e${String(++uuidSeq).padStart(4, '0')}-0000-4000-8000-${String(uuidSeq).padStart(12, '0')}`;

/**
 * A finished chat, laid out the way the CLI writes one: the prompt, a few steps with their tool
 * calls and results, and usage on every assistant line so it has a cost. `daysAgo` spreads the
 * history over the weeks the usage page draws.
 */
export function transcript(w, cwd, { prompt, startedMinutesAgo, model = 'claude-sonnet-5', steps, outputTokens = 320 }) {
  const id = uuid();
  const lines = [];
  let minute = startedMinutesAgo;
  let parent = null;
  const push = (entry) => {
    const uuidOf = uuid();
    lines.push({ ...entry, uuid: uuidOf, parentUuid: parent, sessionId: id, timestamp: minutesAgo(minute), cwd, version: '2.1.277', gitBranch: 'main' });
    parent = uuidOf;
    minute = Math.max(0, minute - 0.4);
  };
  const usage = (out) => ({ input_tokens: 1200, output_tokens: out, cache_read_input_tokens: 18_000, cache_creation_input_tokens: 2400 });
  push({ type: 'user', message: { role: 'user', content: prompt } });
  for (const step of steps) {
    if (step.say) push({ type: 'assistant', message: { id: `msg_${uuid()}`, role: 'assistant', model, content: [{ type: 'text', text: step.say }], usage: usage(outputTokens) } });
    if (step.bash) {
      const toolId = `toolu_${uuid().replaceAll('-', '').slice(0, 22)}`;
      push({ type: 'assistant', message: { id: `msg_${uuid()}`, role: 'assistant', model, content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command: step.bash, description: step.description ?? step.bash } }], usage: usage(90) } });
      push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: step.output ?? '' }] } });
    }
  }
  const dir = join(w.dirs.config, 'projects', projectKey(cwd));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return id;
}

export function seedChats(w, { harbor, lumen, atlas }) {
  transcript(w, harbor, {
    prompt: 'Why does the checkout test flake on CI but never locally?',
    startedMinutesAgo: 95,
    steps: [
      { say: 'I will run the suite a few times with a fixed seed to see whether the order matters.' },
      { bash: 'for i in 1 2 3; do node --test --test-shuffle; done', output: '# pass 14\n# fail 0\n# pass 13\n# fail 1\n# pass 14\n# fail 0' },
      { say: 'It fails when `refunds.test.js` runs first: it leaves the clock mocked. Restoring it in an `after` hook fixes the flake.' },
    ],
  });
  transcript(w, harbor, {
    prompt: 'Add cursor pagination to GET /orders',
    startedMinutesAgo: 60 * 5,
    model: 'claude-opus-5',
    steps: [
      { say: 'Reading how the orders route builds its response.' },
      { bash: 'sed -n 1,40p src/routes/orders.js', output: "const ORDERS = [{ id: 'ord_1', total: 42 }, …]" },
      { say: 'Added `?cursor=` and `?limit=` with a 100 cap, and two tests for the edges.' },
    ],
  });
  transcript(w, harbor, {
    prompt: 'Draft the release notes for 1.8.0 from the merged pull requests',
    startedMinutesAgo: 60 * 26,
    steps: [
      { bash: 'git log --oneline v1.7.0..HEAD', output: 'a41c2d9 feat: webhook retries\n19be07a fix: totals round half to even\n…' },
      { say: 'Drafted `CHANGELOG.md` for 1.8.0: two features, three fixes, no breaking change.' },
    ],
  });
  transcript(w, lumen, {
    prompt: 'Move the theme colours into CSS variables and add a dark theme',
    startedMinutesAgo: 60 * 3,
    steps: [
      { bash: 'grep -rn "#e8743b" src | wc -l', output: '23' },
      { say: 'Replaced 23 literal colours with variables; the dark theme overrides eleven of them.' },
    ],
  });
  transcript(w, lumen, {
    prompt: 'Upgrade the router to v7 and fix the type errors',
    startedMinutesAgo: 60 * 30,
    steps: [{ bash: 'npx tsc --noEmit | tail -3', output: 'Found 0 errors.' }, { say: 'Upgraded; four loaders needed the new `params` type.' }],
  });
  transcript(w, atlas, {
    prompt: 'Write a getting-started guide for the orders API',
    startedMinutesAgo: 60 * 50,
    steps: [{ say: 'Wrote `guides/orders.md` with an example request for each endpoint.' }],
  });
  // Older work, so the usage page has weeks to draw: a chat every day or two, on each project
  const older = [
    [harbor, 'Retry the webhook deliveries with backoff', 'claude-sonnet-5'],
    [lumen, 'Lazy-load the product gallery', 'claude-sonnet-5'],
    [harbor, 'Round totals half to even', 'claude-opus-5'],
    [atlas, 'Document the refunds endpoint', 'claude-haiku-5'],
    [lumen, 'Fix the focus ring on the cart button', 'claude-sonnet-5'],
    [harbor, 'Split the shipments module', 'claude-opus-5'],
  ];
  for (let day = 2; day <= 26; day += 2) {
    const [cwd, prompt, model] = older[day % older.length];
    transcript(w, cwd, { prompt, startedMinutesAgo: day * 24 * 60 + (day % 5) * 37, model, outputTokens: 900 + (day % 7) * 260, steps: [{ say: 'Done, with a test for it.' }, { bash: 'node --test', output: '# pass 16\n# fail 0' }, { say: 'All green.' }] });
  }
}

/** The cron slot `back` periods before now, at `hour`:00 UTC: a history that agrees with the expression beside it. */
function slotBefore(hour, back, periodDays = 1) {
  const slot = new Date();
  slot.setUTCHours(hour, 0, 0, 0);
  if (slot.getTime() > Date.now()) slot.setUTCDate(slot.getUTCDate() - periodDays);
  slot.setUTCDate(slot.getUTCDate() - periodDays * back);
  return slot;
}

export async function seedSchedules(w, harbor) {
  const { api } = w;
  const audit = await api.post('/schedules', {
    name: 'Nightly dependency audit',
    cron: '0 3 * * *',
    timezone: 'UTC',
    overlap: 'skip',
    target: { kind: 'chat', chat: { prompt: 'Audit the dependencies for advisories and open a pull request for the safe upgrades', cwd: harbor, permissionMode: 'acceptEdits', permissionPrompts: 'none' } },
  });
  const notes = await api.post('/schedules', {
    name: 'Weekly release notes',
    cron: '0 9 * * 1',
    timezone: 'UTC',
    overlap: 'queue',
    target: {
      kind: 'orchestration',
      spec: { name: 'release-notes', objective: "Draft the week's release notes", cwd: harbor, worktree: false, permissionPrompts: 'none', tasks: [{ id: 'notes', name: 'Release notes', prompt: 'Draft the release notes from the merged pull requests' }] },
    },
  });
  await api.post('/schedules', {
    name: 'Flaky test sweep',
    cron: '30 */6 * * *',
    timezone: 'UTC',
    enabled: false,
    target: { kind: 'chat', chat: { prompt: 'Run the suite five times shuffled and report any test that fails only sometimes', cwd: harbor, permissionPrompts: 'none' } },
  });
  const db = new DatabaseSync(join(w.dirs.data, 'wrapper.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const insert = db.prepare('INSERT INTO schedule_runs (id, schedule_id, at, slot, status, chat_id, orchestration_id, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const run = (scheduleId, slot, status, error = null) => insert.run(uuid(), scheduleId, new Date(slot.getTime() + 1000).toISOString(), slot.toISOString(), status, null, null, error);
  run(audit.id, slotBefore(3, 3), 'started');
  run(audit.id, slotBefore(3, 2), 'started');
  run(audit.id, slotBefore(3, 1), 'overlapped', 'the run of the slot before was still working');
  run(audit.id, slotBefore(3, 0), 'started');
  const monday = slotBefore(9, 0);
  while (monday.getUTCDay() !== 1) monday.setUTCDate(monday.getUTCDate() - 1);
  run(notes.id, monday, 'started');
  db.close();
}

/** A shell command that writes a file, for a `run:` line: one argument per line, since a script line cannot hold a newline. */
export const shellQuote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
export const writeFileCommand = (path, content) => `mkdir -p ${dirname(path)} && printf '%s\\n' ${content.replace(/\n$/, '').split('\n').map(shellQuote).join(' ')} > ${path}`;
