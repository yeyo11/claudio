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
  'src/shipments/track.js':
    "import { setTimeout as wait } from 'node:timers/promises';\n\n/** Asks the carrier every `every` ms until the parcel is delivered, or `tries` run out. */\nexport async function track(status, { every = 1200, tries = 10 } = {}) {\n  for (let asked = 1; asked <= tries; asked++) {\n    if ((await status()) === 'delivered') return asked;\n    await wait(every);\n  }\n  return 0;\n}\n",
  // On the real clock, as a polling test often is: the suite takes a few seconds, which is what a
  // clip of an agent running it shows, with no `sleep` standing in for work
  'test/track.test.js':
    "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { track } from '../src/shipments/track.js';\n\ntest('a parcel in transit is asked about again until it is delivered', async () => {\n  const answers = ['in_transit', 'in_transit', 'delivered'];\n  const started = Date.now();\n  assert.equal(await track(async () => answers.shift()), 3);\n  assert.ok(Date.now() - started >= 2400);\n});\n",
};
export const LUMEN = {
  'package.json': `${JSON.stringify({ name: 'lumen-web', version: '0.9.2', private: true, type: 'module' }, null, 2)}\n`,
  'README.md': '# lumen-web\n\nThe Harbor storefront.\n',
  'src/theme.css': ':root {\n  --accent: #e8743b;\n}\n',
  // What the devices clip runs on gpu-box: a renderer that takes a few seconds for the catalogue,
  // and a profiler that samples until it is stopped
  'scripts/thumbnails.mjs':
    "import { writeFileSync } from 'node:fs';\nimport { setTimeout as wait } from 'node:timers/promises';\n\nconst images = 412;\nconst batch = 80;\nfor (let done = 0; done < images; done += batch) {\n  await wait(900);\n  console.log(`${Math.min(done + batch, images)} of ${images}`);\n}\nwriteFileSync('thumbnails.txt', `${images} thumbnails\\n`);\n",
  'scripts/profile-resize.mjs':
    "import { setTimeout as wait } from 'node:timers/promises';\n\nconst seconds = Number(process.argv[process.argv.indexOf('--seconds') + 1]) || 60;\nconst end = Date.now() + seconds * 1000;\nfor (let sampled = 0; Date.now() < end; sampled += 40) {\n  await wait(5000);\n  console.log(`${sampled + 40} images sampled`);\n}\n",
};
export const ATLAS = {
  'package.json': `${JSON.stringify({ name: 'atlas-docs', version: '0.4.0', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  'README.md': '# atlas-docs\n\nGuides and the API reference.\n',
  'guides/getting-started.md': '# Getting started\n',
  'test/guides.test.js':
    "import assert from 'node:assert/strict';\nimport { readdirSync, readFileSync } from 'node:fs';\nimport { test } from 'node:test';\n\ntest('every guide opens with a title', () => {\n  for (const file of readdirSync('guides')) assert.match(readFileSync(`guides/${file}`, 'utf8'), /^# /);\n});\n",
};

/**
 * The accounts in frame, as one team's: Maya's own login, the team's shared one, her personal Pro
 * plan, and two tokens (the CI's and the nightly jobs'). `now` is where the five-hour window stands,
 * `week` the seven-day one, `scoped` the weekly limit of one model: each account reads differently.
 * Every address is on example.com.
 */
export const ACCOUNTS = [
  { id: 'default', alias: null, email: 'maya@example.com', organization: 'Northwind Labs', plan: 'team', now: 82, resetsInHours: 1.3, perHour: 22, week: 46, weekResetsInHours: 76, scoped: 31 },
  { id: 'acc-3f9a1c2e', alias: 'ops', email: 'ops@example.com', organization: 'Northwind Labs', plan: 'team', now: 12, resetsInHours: 3.6, perHour: 8, week: 27, weekResetsInHours: 120, scoped: 6 },
  { id: 'acc-7b04d5e1', alias: null, email: 'maya.lind@example.com', organization: null, plan: 'pro', now: 3, resetsInHours: 4.8, perHour: 3, week: 64, weekResetsInHours: 30, scoped: 52 },
];
/** The token accounts, by alias: who the fake CLI says each is once it is added (profileAccount) */
export const TOKEN_ACCOUNTS = {
  'ci-bot': { email: 'ci@example.com', organization: 'Northwind Labs', plan: 'max', now: 91, resetsInHours: 2.2, week: 58, weekResetsInHours: 50, scoped: 23 },
  nightly: { email: 'nightly@example.com', organization: 'Northwind Labs', plan: 'max', now: 100, resetsInHours: 4, week: 71, weekResetsInHours: 90, scoped: 40 },
};

/** The file the fake CLI reads its account from in a config dir (e2e/fake-cli/README.md, "One account per config dir") */
export function profileAccount(dir, a) {
  mkdirSync(dir, { recursive: true });
  const profile = { email: a.email, organization: a.organization, subscriptionType: a.plan, fiveHour: a.now, fiveHourResetsInHours: a.resetsInHours, sevenDay: a.week, sevenDayResetsInHours: a.weekResetsInHours, sevenDayScoped: a.scoped };
  writeFileSync(join(dir, 'fake-account.json'), `${JSON.stringify(profile, null, 2)}\n`);
}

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
    profileAccount(dir, account);
    const window = (pct, hours) => ({ utilization: pct, resets_at: new Date(Date.now() + hours * 3_600_000).toISOString() });
    const cache = { cachedUsageUtilization: { fetchedAtMs: Date.now(), utilization: { five_hour: window(account.now, account.resetsInHours), seven_day: window(account.week, account.weekResetsInHours) } } };
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ ...cache, oauthAccount: { emailAddress: account.email, organizationName: account.organization } }));
  }
}

/**
 * A token account added through the API, given its invented identity: the fake CLI reads it from
 * the account's dir. With `reread`, the server is asked to read the account again, so its card shows
 * it and not what a first check read before the file was there. Without, the account keeps no
 * reading until it runs: one meant to hit its limit mid-turn would otherwise be passed over at the
 * start, its five hours already read as spent.
 */
export async function nameTokenAccount(w, account, alias, { reread = true } = {}) {
  const profile = TOKEN_ACCOUNTS[alias];
  if (!profile) throw new Error(`no invented identity for the token account "${alias}"`);
  profileAccount(join(w.dirs.data, 'accounts', account.id), profile);
  if (!reread) return;
  await w.api.post(`/accounts/${account.id}/refresh`).catch(() => null);
  await w.api.get(`/accounts/${account.id}/models?refresh=1`).catch(() => null);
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

/** The finished chats of the last weeks, in the language of the recording (copy.mjs, `history`). */
export function seedChats(w, repos, C) {
  const cwdOf = (repo) => {
    const cwd = repos[repo];
    if (!cwd) throw new Error(`no repository "${repo}" in this world`);
    return cwd;
  };
  for (const chat of C.history.recent) {
    transcript(w, cwdOf(chat.repo), { prompt: chat.prompt, startedMinutesAgo: chat.minutes, steps: chat.steps, ...(chat.model ? { model: chat.model } : {}) });
  }
  // Older work, so the usage page has weeks to draw: a chat every day or two, on each project
  const older = C.history.older;
  const [done, green] = C.history.olderSteps;
  for (let day = 2; day <= 26; day += 2) {
    const [repo, prompt, model] = older[day % older.length];
    transcript(w, cwdOf(repo), { prompt, startedMinutesAgo: day * 24 * 60 + (day % 5) * 37, model, outputTokens: 900 + (day % 7) * 260, steps: [{ say: done }, { bash: 'node --test', output: '# pass 16\n# fail 0' }, { say: green }] });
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


export async function seedSchedules(w, harbor, C) {
  const { api } = w;
  const [auditName, auditPrompt] = C.schedules.audit;
  const [notesName, notesObjective, notesTask, notesPrompt] = C.schedules.notes;
  const [sweepName, sweepPrompt] = C.schedules.sweep;
  const audit = await api.post('/schedules', {
    name: auditName,
    cron: '0 3 * * *',
    timezone: 'UTC',
    overlap: 'skip',
    target: { kind: 'chat', chat: { prompt: auditPrompt, cwd: harbor, permissionMode: 'acceptEdits', permissionPrompts: 'none' } },
  });
  const notes = await api.post('/schedules', {
    name: notesName,
    cron: '0 9 * * 1',
    timezone: 'UTC',
    overlap: 'queue',
    target: {
      kind: 'orchestration',
      spec: { name: 'release-notes', objective: notesObjective, cwd: harbor, worktree: false, permissionPrompts: 'none', tasks: [{ id: 'notes', name: notesTask, prompt: notesPrompt }] },
    },
  });
  await api.post('/schedules', {
    name: sweepName,
    cron: '30 */6 * * *',
    timezone: 'UTC',
    enabled: false,
    target: { kind: 'chat', chat: { prompt: sweepPrompt, cwd: harbor, permissionPrompts: 'none' } },
  });
  const db = new DatabaseSync(join(w.dirs.data, 'wrapper.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const insert = db.prepare('INSERT INTO schedule_runs (id, schedule_id, at, slot, status, chat_id, orchestration_id, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const run = (scheduleId, slot, status, error = null) => insert.run(uuid(), scheduleId, new Date(slot.getTime() + 1000).toISOString(), slot.toISOString(), status, null, null, error);
  run(audit.id, slotBefore(3, 3), 'started');
  run(audit.id, slotBefore(3, 2), 'started');
  // No error text: the app words an overlapped run itself, in the page's language
  run(audit.id, slotBefore(3, 1), 'overlapped');
  run(audit.id, slotBefore(3, 0), 'started');
  const monday = slotBefore(9, 0);
  while (monday.getUTCDay() !== 1) monday.setUTCDate(monday.getUTCDate() - 1);
  run(notes.id, monday, 'started');
  db.close();
}

/** A shell command that writes a file, for a `run:` line: one argument per line, since a script line cannot hold a newline. */
export const shellQuote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
export const writeFileCommand = (path, content) => `mkdir -p ${dirname(path)} && printf '%s\\n' ${content.replace(/\n$/, '').split('\n').map(shellQuote).join(' ')} > ${path}`;
