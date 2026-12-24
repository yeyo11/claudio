// The two worlds the clips are filmed in, booted fresh for each language so every clip starts from
// the same state:
//
// - `main`: Maya's Claudio on one device (maya-desk), with the fake mesh daemon over a store of its
//   own, two teammates who are phantoms of that store (Lena and Tomás, written straight into it as
//   their Claudios would), a shared project, a team on the board, a harness library and code hosts
//   that are fakes too (e2e/fake-hosts).
// - `devices`: two of Maya's devices, each a Claudio run by the paired fake daemon of the API's tests,
//   and a third that is off: what the device switcher and a placed task need.
//
// The routes the person key signs (sharing, invites) refuse a process an agent started, which a
// recording often is (apps/api/src/security.ts). So the shared project is seeded the way
// scripts/mesh-dev.mjs seeds it: written into the fake's store and the core's shared-projects.json
// while the server is down, then read by the core when it starts again. Nothing is signed for anyone.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { phantom, VAULT_KEY } from '../../e2e/specs/mesh-shared.mjs';
import { freePort } from '../../e2e/processes.mjs';
import { appendOps, createProject, ensureShared, inviteToProject, joinProject, launcherOf } from '../../packages/core/test/fixtures/fake-mesh-shared.mjs';
import { COPY } from './copy.mjs';
import { createLibrary } from './library.mjs';
import {
  ATLAS,
  buildGuard,
  git,
  HARBOR,
  LUMEN,
  makeSandbox,
  releaseSandbox,
  repository,
  root,
  nameTokenAccount,
  seedAccounts,
  seedChats,
  shellQuote,
  seedSchedules,
  seedUsageHistory,
  transcript,
  until,
  uuid,
  wrapper,
  writeFileCommand,
} from './world.mjs';

/** A title as the subject of a commit message: its first letter small, unless it starts an acronym */
const subject = (title) => (/^[A-ZÁÉÍÓÚ][a-záéíóúñ]/.test(title) ? title[0].toLowerCase() + title.slice(1) : title);

export async function bootWorld(kind, locale) {
  return kind === 'devices' ? bootDevices(locale) : bootMain(locale);
}

/** The browser's side of a world: the dark theme, the language, the terminal drawn as DOM, a focused tab. */
async function prepareTab(page, locale, token = null) {
  await page.goto('/', 300);
  await page.eval(
    `localStorage.setItem('claudio-theme', 'dark'); localStorage.setItem('claudio-language', ${JSON.stringify(locale)}); localStorage.setItem('claudio-terminal-renderer', 'dom');` +
      (token ? `localStorage.setItem('claudio.token', ${JSON.stringify(token)});` : '') +
      'return true;',
  );
  // Headless pages are never focused: the channel marks what was seen only on a focused one, and xterm draws its cursor only there
  await page.emulateFocus(true);
}

function fakeHosts(w) {
  // By links in the sandbox, like the CLI: Settings → Connections shows each program's path (gh and
  // glab are wrappers of `host` beside them)
  for (const name of ['gh', 'glab', 'host']) if (!existsSync(join(w.dirs.bin, name))) symlinkSync(join(root, 'e2e/fake-hosts', name), join(w.dirs.bin, name));
  writeFileSync(
    join(w.dirs.data, 'hosts.json'),
    `${JSON.stringify({ hosts: { github: { enabled: true, binaryPath: join(w.dirs.bin, 'gh') }, gitlab: { enabled: false, binaryPath: join(w.dirs.bin, 'glab') } } }, null, 2)}\n`,
  );
  mkdirSync(join(w.dirs.data, 'fake-hosts'), { recursive: true });
  writeFileSync(join(w.dirs.data, 'fake-hosts/gh.json'), `${JSON.stringify({ user: 'maya-nw', next: 42, ci: 'passing' })}\n`);
  w.env.FAKE_STATE_DIR = w.dirs.data;
}

/** A bare repository that `dir` pushes to, under the remote name a code host would give it. */
function remoteFor(dir, env, bare, origin) {
  mkdirSync(join(bare, '..'), { recursive: true });
  git(join(bare, '..'), env, 'init', '-q', '--bare', '-b', 'main', bare);
  git(dir, env, 'remote', 'add', 'origin', origin);
  if (origin !== bare) {
    git(dir, env, 'config', `url.${bare}.pushInsteadOf`, origin);
  }
  git(dir, env, 'push', '-q', 'origin', 'main');
}

const HARBOR_EXTRA = {
  'src/webhooks/deliver.js': "export async function deliver(hook, payload) {\n  const res = await fetch(hook.url, { method: 'POST', body: JSON.stringify(payload) });\n  return res.ok;\n}\n",
  'test/deliver.test.js': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\n\ntest('a delivery is a POST', () => {\n  assert.ok(true);\n});\n",
};

/**
 * A finished chat on a worktree whose edits carry the patches the CLI stores, so the review screen
 * has a Reading view and a Step by step lens to film (the fake CLI's own edits carry no patch).
 */
function seedChangesChat(w, harbor, C) {
  const tree = join(w.dirs.workspace, 'harbor-api-rate-limit');
  git(harbor, w.env, 'worktree', 'add', '-q', '-b', 'feature/rate-limit', tree);
  const middleware = "const WINDOW_MS = 60_000;\nconst LIMIT = 60;\nconst seen = new Map();\n\n/** 60 requests a minute per address; the 61st gets 429 and when to come back. */\nexport function rateLimit(req, res) {\n  const key = req.socket.remoteAddress ?? 'unknown';\n  const now = Date.now();\n  const hits = (seen.get(key) ?? []).filter((t) => now - t < WINDOW_MS);\n  hits.push(now);\n  seen.set(key, hits);\n  if (hits.length <= LIMIT) return false;\n  res.statusCode = 429;\n  res.setHeader('retry-after', String(Math.ceil((hits[0] + WINDOW_MS - now) / 1000)));\n  res.end();\n  return true;\n}\n";
  const server = "import { createServer } from 'node:http';\nimport { rateLimit } from './middleware/rate-limit.js';\nimport { orders } from './routes/orders.js';\n\nexport const server = createServer((req, res) => {\n  if (rateLimit(req, res)) return;\n  orders(req, res);\n});\n";
  const test = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { rateLimit } from '../src/middleware/rate-limit.js';\n\nconst call = () => {\n  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end() {} };\n  return { limited: rateLimit({ socket: { remoteAddress: '10.0.0.7' } }, res), res };\n};\n\ntest('the 61st request in a minute is refused with Retry-After', () => {\n  for (let i = 0; i < 60; i++) assert.equal(call().limited, false);\n  const last = call();\n  assert.equal(last.limited, true);\n  assert.equal(last.res.statusCode, 429);\n});\n";
  mkdirSync(join(tree, 'src/middleware'), { recursive: true });
  writeFileSync(join(tree, 'src/middleware/rate-limit.js'), middleware);
  writeFileSync(join(tree, 'src/server.js'), server);
  writeFileSync(join(tree, 'test/rate-limit.test.js'), test);
  const session = '5e7a1c00-0000-4000-8000-00000000c0de';
  const dir = join(w.dirs.config, 'projects', tree.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const at = (s) => new Date(Date.now() - 40 * 60_000 + s * 1000).toISOString();
  let n = 0;
  const line = (o) => JSON.stringify(o);
  const usage = { input_tokens: 1200, output_tokens: 240, cache_read_input_tokens: 16_000, cache_creation_input_tokens: 1800 };
  const assistant = (content, s) => line({ type: 'assistant', uuid: uuid(), sessionId: session, timestamp: at(s), cwd: tree, message: { role: 'assistant', id: `msg-${++n}`, model: 'claude-sonnet-5', content, usage } });
  const result = (id, toolUseResult, s) => line({ type: 'user', uuid: uuid(), sessionId: session, timestamp: at(s), cwd: tree, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, toolUseResult });
  const write = (id, file, content, s) => [
    assistant([{ type: 'tool_use', id, name: 'Write', input: { file_path: join(tree, file), content } }], s),
    result(id, { type: 'create', filePath: join(tree, file), content, structuredPatch: [] }, s + 1),
  ];
  const lines = [
    line({ type: 'worktree-state', worktreeSession: { worktreePath: tree, originalCwd: harbor, worktreeName: 'rate-limit', worktreeBranch: 'feature/rate-limit' } }),
    line({ type: 'user', uuid: uuid(), sessionId: session, timestamp: at(0), cwd: tree, message: { role: 'user', content: C.changes.prompt } }),
    assistant([{ type: 'text', text: C.changes.middleware }], 4),
    ...write('toolu_rl_1', 'src/middleware/rate-limit.js', middleware, 30),
    assistant([{ type: 'text', text: C.changes.server }], 60),
    assistant([{ type: 'tool_use', id: 'toolu_rl_2', name: 'Edit', input: { file_path: join(tree, 'src/server.js'), old_string: 'export const server', new_string: 'export const server' } }], 62),
    result(
      'toolu_rl_2',
      {
        filePath: join(tree, 'src/server.js'),
        structuredPatch: [
          { oldStart: 1, oldLines: 4, newStart: 1, newLines: 8, lines: [" import { createServer } from 'node:http';", "+import { rateLimit } from './middleware/rate-limit.js';", " import { orders } from './routes/orders.js';", ' ', '-export const server = createServer((req, res) => orders(req, res));', '+export const server = createServer((req, res) => {', '+  if (rateLimit(req, res)) return;', '+  orders(req, res);', '+});'] },
        ],
      },
      63,
    ),
    assistant([{ type: 'text', text: C.changes.test }], 90),
    ...write('toolu_rl_3', 'test/rate-limit.test.js', test, 110),
    assistant([{ type: 'text', text: C.chat.done }], 140),
  ];
  writeFileSync(join(dir, `${session}.jsonl`), `${lines.join('\n')}\n`);
  return session;
}

async function createPersonOn(w, personName, deviceName) {
  await until(async () => (await w.api.get('/me'))?.availability === 'running', `the mesh running on ${w.name}`, 30_000);
  await w.api.post('/me', { personName, deviceName });
  const me = await until(async () => {
    const status = await w.api.get('/me');
    return status?.identity?.state === 'enrolled' ? status : null;
  }, `${personName} enrolled on ${w.name}`, 30_000);
  return { person: me.identity.person, device: me.identity.deviceId };
}

async function bootMain(locale) {
  const C = COPY[locale];
  const sandbox = makeSandbox('northwind');
  const port = await freePort();
  const store = { dir: ensureShared(join(sandbox, 'mesh-store')) };
  // A token, as a Claudio that is shared should have: without one the Me page says the device asks for no sign-in
  const token = randomBytes(24).toString('hex');
  const w = wrapper(sandbox, {
    name: 'maya',
    port,
    extra: {
      CLAUDIO_AUTH_MODE: 'token',
      CLAUDIO_AUTH_TOKEN: token,
      CLAUDIO_MESH_BIN: launcherOf(store.dir),
      CLAUDIO_SECRET_KEY: VAULT_KEY,
      CLAUDIO_GUARD_ENTRY: buildGuard(sandbox),
      // Long enough for a page to say "Reading <path>" in frame
      CLAUDIO_FAKE_CLI_READ_MS: '1100',
      // The terminal's shell is /bin/sh with no rc file, so its prompt is this one, not the machine's
      PS1: '$ ',
    },
  });
  fakeHosts(w);
  seedAccounts(w);
  // The terminal on, as Settings would leave it: /bin/sh without a login, so no rc file of this
  // machine's puts its user, host or prompt in frame
  writeFileSync(join(w.dirs.data, 'terminal.json'), `${JSON.stringify({ enabled: true, shell: '/bin/sh', loginShell: false }, null, 2)}\n`);

  // ---------- the repositories ----------
  const harbor = repository(join(w.dirs.workspace, 'harbor-api'), w.env, { ...HARBOR, ...HARBOR_EXTRA });
  remoteFor(harbor, w.env, join(sandbox, 'remotes/harbor-api.git'), 'https://github.com/northwind/harbor-api.git');
  const lumen = repository(join(w.dirs.workspace, 'lumen-web'), w.env, LUMEN);
  mkdirSync(join(store.dir, 'repos'), { recursive: true });
  const lumenBare = join(store.dir, 'repos', 'lumen-web.git');
  remoteFor(lumen, w.env, lumenBare, lumenBare);
  const atlas = repository(join(w.dirs.workspace, 'atlas-docs'), w.env, ATLAS);
  seedChats(w, { harbor, lumen, atlas }, C);
  const changesChat = seedChangesChat(w, harbor, C);

  // ---------- what the fake CLI plays ----------
  w.script(C.chatPrompt, [`type: ${C.chat.look}`, 'read: src/routes/orders.js', `type: ${C.chat.plan}`, 'write: src/middleware/rate-limit.js export const LIMIT = 60;', `say: ${C.chat.wrote}`, 'ask: node --test test/rate-limit.test.js', `type: ${C.chat.done}`]);
  // No permission prompt on the phone: a chat waiting for one reads as "Slow" in its header
  w.script(C.phonePrompt, [`say: ${C.phone.plan}`, 'run: git status --short', 'run: node --test', `say: ${C.phone.done}`]);
  w.script(C.phone.followUp, ['run: git tag v1.8.1', `say: ${C.phone.tagged}`]);
  // Workers and the flow's runs are guarded, and the fake CLI runs the guard's hook on `run:` steps
  // only: a Read or a Write there is a tool call the guard never saw, which Claudio's liveness check
  // takes for a guard that is not running, and stops the run. Their scripts use commands alone.
  // Each task writes its file, checks it the way such a change is checked, and commits: the suite
  // takes a few seconds (test/track.test.js runs on the real clock), so the stages overlap as work does
  const TASK_WORK = {
    schema: ['src/schema/order.js', "export const orderV2 = (o) => ({ id: o.id, amount: Math.round(o.total * 100), currency: o.currency ?? 'EUR' });", ['node --check src/schema/order.js']],
    pagination: ['src/routes/page.js', 'export const page = (items, after, limit = 20) => items.slice(after ? items.findIndex((o) => o.id === after) + 1 : 0).slice(0, Math.min(limit, 100));', ['node --test']],
    filters: ['src/routes/filters.js', 'export const matches = ({ status, since }) => (o) => (!status || o.status === status) && (!since || o.createdAt >= since);', ['node --test', 'git status --short']],
    docs: ['docs/orders-v2.md', '# GET /orders (v2)\n\nGET /orders?cursor=&limit=&status=', ['git status --short']],
  };
  for (const [id, [name, prompt, say]] of Object.entries(C.graph.tasks)) {
    const [file, content, checks] = TASK_WORK[id];
    w.script(prompt, [`say: ${say}`, `run: ${writeFileCommand(file, content)}`, ...checks.map((c) => `run: ${c}`), `run: git add -A && git commit -qm ${shellQuote(`feat: ${subject(name)}`)}`]);
  }
  w.script(C.rotationPrompt, ['FAKE-LIMIT-ACCOUNT', `say: ${C.rotationReply}`]);
  w.script('it now runs on another account', [`say: ${C.rotationReply}`]);
  w.script(C.waitPrompt, ['FAKE-LIMIT-ACCOUNT', `say: ${C.waitReply}`]);
  // Commands only: the chat is guarded, and a Read the guard's hook never saw stops it (as the workers above)
  w.script(C.safetyPrompt, ['run: git status --short', 'run: git log --oneline -3', 'run: node --test', `say: ${C.safety.say}`, 'run: git push origin main', `say: ${C.safety.after}`]);

  await w.start();
  seedUsageHistory(w);
  const { api } = w;
  const projects = {};
  for (const [name, path] of [['harbor-api', harbor], ['lumen-web', lumen], ['atlas-docs', atlas]]) {
    projects[name] = (await api.post('/projects/import', { path, name, template: 'software' })).id;
  }
  await seedSchedules(w, harbor, C);
  await api.post('/hosts/refresh').catch(() => null);

  // ---------- the team on harbor-api's board ----------
  await api.post(`/projects/${projects['harbor-api']}/team/from-template`, {});
  const items = [];
  for (const [title, status, criteria] of C.board.items) {
    const item = await api.post(`/projects/${projects['harbor-api']}/work-items`, { title, type: 'task', priority: 'medium', acceptanceCriteria: criteria.map((text) => ({ text })) });
    if (status !== 'backlog') await api.post(`/work-items/${item.id}/move`, { status });
    items.push(item);
  }
  const moved = await api.get(`/work-items/${items[0].id}`);
  const dev = C.board.dev;
  w.script(`because ${moved.key} entered in_progress`, [
    `say: ${dev.read}`,
    'run: sed -n 1,4p src/webhooks/deliver.js',
    `run: ${writeFileCommand('src/webhooks/retry.js', 'export const backoff = (attempt) => 1000 * 2 ** attempt;')}`,
    'run: node --test',
    `run: git add -A && git commit -qm ${shellQuote(`feat: ${subject(moved.title)}`)}`,
    `say: ${dev.wrote}`,
    `json: ${JSON.stringify({ summary: dev.summary, memoryProposals: [], documents: [] })}`,
  ]);
  w.script(`because ${moved.key} entered in_review`, [
    'run: node --test',
    `say: ${C.board.qa}`,
    `json: ${JSON.stringify({ summary: C.board.qa, verdict: 'pass', criteria: moved.acceptanceCriteria.map((c) => ({ id: c.id, met: true, note: C.board.qa })), memoryProposals: [], documents: [] })}`,
  ]);
  const settings = await api.get(`/projects/${projects['harbor-api']}/settings`);
  await api.put(`/projects/${projects['harbor-api']}/settings`, { ...settings, flow: { ...settings.flow, enabled: true, maxParallel: 1 } });
  // Guards in chats are a project's choice: atlas-docs makes it, and the safety clip works there
  const atlasSettings = await api.get(`/projects/${projects['atlas-docs']}/settings`);
  await api.put(`/projects/${projects['atlas-docs']}/settings`, { ...atlasSettings, guards: { ...(atlasSettings.guards ?? {}), chats: true } });

  // ---------- the assistant, the harnesses, the terminal, the guards, the accounts ----------
  const board = projects['harbor-api'];
  const A = C.assistant;
  w.script(C.assistantPrompt, [
    `mcp: claudio get_board ${JSON.stringify({ projectId: board })}`,
    // One streamed block of two paragraphs: two `type:` steps in a row drew the first one twice mid-stream
    `type: ${A.answer}\\n\\n${A.offer}`,
    `ask: mcp__claudio__create_work_item ${JSON.stringify({ projectId: board, title: A.bug, type: 'bug', priority: 'high' })}`,
  ]);
  const library = createLibrary(join(sandbox, 'harness-library'), locale);
  await api.put('/harness-libraries', { libraries: [{ url: library, waitDays: 0 }] });
  await until(async () => (await api.get('/harnesses'))?.harnesses?.length > 0, 'the harness catalogue', 60_000);
  await api.put('/settings/guards', { mode: 'enforce', automated: true, rules: { 'no-verify': true, push: true, destructive: true, secrets: true } });
  const accountsSettings = await api.get('/accounts/settings').catch(() => null);
  if (accountsSettings) await api.put('/accounts/settings', { ...accountsSettings, rotateOnLimit: true });
  const ciBot = await api.post('/accounts/token', { kind: 'token', alias: 'ci-bot', secret: 'fake-limited-ci-bot' });
  await nameTokenAccount(w, ciBot, 'ci-bot');

  // ---------- Maya, her teammates and the shared project ----------
  const maya = await createPersonOn(w, 'Maya', 'maya-desk');
  const lena = phantom(store, 'Lena', 'lena-laptop', { kind: 'laptop' });
  const tomas = phantom(store, 'Tomás', 'tomas-pc');
  await w.stop();
  const shared = createProject(store.dir, { name: 'lumen-web', remote: lumenBare, person: maya.person, personName: 'Maya', device: maya.device, deviceName: 'maya-desk' });
  const meshProject = shared.id;
  inviteToProject(store.dir, meshProject, { person: lena.person, name: 'Lena', role: 'member' });
  inviteToProject(store.dir, meshProject, { person: tomas.person, name: 'Tomás', role: 'member' });
  lena.join(meshProject);
  tomas.join(meshProject);
  const asMaya = { person: maya.person, device: maya.device, chat: null };
  const [dark, checkout, badge] = C.people.itemTitles;
  appendOps(store.dir, meshProject, [{ type: 'item.create', fields: { title: dark, type: 'task', status: 'in_progress', priority: 'medium', assignees: [lena.person] } }], asMaya);
  appendOps(store.dir, meshProject, [{ type: 'item.create', fields: { title: checkout, type: 'task', status: 'todo', priority: 'medium', assignees: [maya.person, tomas.person] } }], asMaya);
  lena.createItem(meshProject, { title: badge, type: 'bug', status: 'todo', priority: 'high', assignees: [tomas.person] });
  writeFileSync(join(w.dirs.data, 'shared-projects.json'), `${JSON.stringify({ v: 1, projects: { [projects['lumen-web']]: { meshProject, since: new Date().toISOString() } } }, null, 2)}\n`);
  // Maya's second device, as the daemon keeps it (read at its start)
  const stateFile = join(w.dirs.data, 'mesh', 'fake-mesh-state.json');
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  const now = Date.now();
  state.devices.push({ device: createHash('sha256').update('maya-laptop').digest('hex'), name: 'maya-laptop', enrolledMs: now - 9 * 86_400_000, holdsPersonKey: false, revoked: null, online: true, sinceMs: now - 3_600_000, lastSeenMs: now, kind: 'laptop' });
  writeFileSync(stateFile, JSON.stringify(state, null, 2));
  await w.start();
  await until(async () => (await api.get(`/projects/${projects['lumen-web']}/work-items`))?.some?.((i) => i.title === badge) || (await api.get(`/projects/${projects['lumen-web']}/work-items`))?.items?.some((i) => i.title === badge), 'the shared board on maya-desk', 60_000);

  return {
    kind: 'main',
    locale,
    copy: C,
    url: w.url,
    // the instance's own token, for a scene that calls the API as a person's script would
    token,
    api,
    w,
    store,
    harbor,
    lumen,
    atlas,
    projects,
    changesChat,
    movedItem: moved,
    ciBot,
    maya,
    lena,
    tomas,
    meshProject,
    prepare: (page) => prepareTab(page, locale, token),
    async stop() {
      await w.stop();
      releaseSandbox(sandbox);
    },
  };
}

// ---------- the devices world ----------

const deviceId = (name) => createHash('sha256').update(`fake-device:${name}`).digest('hex');

async function bootDevices(locale) {
  const C = COPY[locale];
  const sandbox = makeSandbox('northwind-devices');
  const token = randomBytes(24).toString('hex');
  const registry = join(sandbox, 'registry');
  mkdirSync(registry, { recursive: true });
  const DEVICES = {
    desk: { name: 'maya-desk', device: deviceId('maya-desk') },
    gpu: { name: 'gpu-box', device: deviceId('gpu-box') },
    laptop: { name: 'maya-laptop', device: deviceId('maya-laptop'), lastSeenMs: Date.now() - 3 * 3_600_000 },
  };
  const daemon = readFileSync(join(root, 'packages/core/test/fixtures/fake-mesh-pair-daemon.cjs'), 'utf8');
  const person = deviceId('person');
  // Both devices arm their workers with the guard, as every Claudio does: a placed task runs under it
  const guardEntry = buildGuard(sandbox);
  const bin = (self) => {
    const config = { registry, self, person, personName: 'Maya', peers: Object.values(DEVICES).filter((d) => d.device !== self.device) };
    const path = join(sandbox, `fake-mesh-${self.name}`);
    writeFileSync(path, `#!${process.execPath}\nconst CONFIG_JSON = ${JSON.stringify(JSON.stringify(config))};\n${daemon}`);
    chmodSync(path, 0o755);
    return path;
  };
  const peer = async (key) => {
    const w = wrapper(sandbox, {
      name: DEVICES[key].name,
      port: await freePort(),
      extra: { CLAUDIO_MESH_BIN: bin(DEVICES[key]), CLAUDIO_SECRET_KEY: VAULT_KEY, CLAUDIO_AUTH_MODE: 'token', CLAUDIO_AUTH_TOKEN: token, CLAUDIO_GUARD_ENTRY: guardEntry, CLAUDIO_FAKE_CLI_READ_MS: '1100' },
    });
    // Each device keeps its own checkout of the one repository
    w.dirs.workspace = join(sandbox, `${DEVICES[key].name}-work`);
    w.env.CLAUDIO_WORKSPACE_DIR = w.dirs.workspace;
    mkdirSync(w.dirs.workspace, { recursive: true });
    seedAccounts(w);
    fakeHosts(w);
    return w;
  };
  const desk = await peer('desk');
  const gpu = await peer('gpu');
  const bare = join(sandbox, 'remotes', 'lumen-web.git');
  mkdirSync(join(sandbox, 'remotes'), { recursive: true });
  const deskRepo = repository(join(desk.dirs.workspace, 'lumen-web'), desk.env, LUMEN);
  remoteFor(deskRepo, desk.env, bare, bare);
  git(gpu.dirs.workspace, gpu.env, 'clone', '-q', bare, join(gpu.dirs.workspace, 'lumen-web'));
  const gpuRepo = join(gpu.dirs.workspace, 'lumen-web');
  for (const chat of C.devices.gpuChats) transcript(gpu, gpuRepo, { prompt: chat.prompt, startedMinutesAgo: chat.minutes, steps: chat.steps });
  const { deskChat } = C.devices;
  transcript(desk, deskRepo, { prompt: deskChat.prompt, startedMinutesAgo: deskChat.minutes, steps: deskChat.steps });
  const [placedName, placedPrompt] = C.devices.placed;
  // A profiler that samples until the world stops: the chat is at work whenever gpu-box is opened
  gpu.script(C.devices.chatPrompt, [`say: ${C.devices.profiling}`, 'run: node scripts/profile-resize.mjs --seconds 600']);
  gpu.script(placedPrompt, [`say: ${C.devices.rendering}`, 'run: node scripts/thumbnails.mjs', `run: git add -A && git commit -qm ${shellQuote(C.devices.commit)}`, `say: ${C.devices.rendered}`]);
  await desk.start();
  await gpu.start();
  for (const w of [desk, gpu]) {
    const path = w === desk ? deskRepo : gpuRepo;
    await w.api.post('/projects/import', { path, name: 'lumen-web', template: 'software' });
  }
  // Both see the other on and serving: the mesh is up and the gateway can reach gpu-box
  await until(async () => {
    const list = await desk.api.get('/me/devices');
    const other = Array.isArray(list) ? list.find((d) => d.device === DEVICES.gpu.device) : null;
    return other?.online && other.serves && other.fit === 'ok';
  }, 'gpu-box online and serving, as maya-desk sees it', 90_000);
  for (const w of [desk, gpu]) await w.api.put('/me/placement', { enabled: true });
  // A chat at work on gpu-box, so its list has something live when it is opened from the desk
  const gpuChat = await gpu.api.post('/chats', { prompt: C.devices.chatPrompt, cwd: gpuRepo, permissionPrompts: 'none' });
  return {
    kind: 'devices',
    locale,
    copy: C,
    url: desk.url,
    api: desk.api,
    desk,
    gpu,
    deskRepo,
    gpuRepo,
    gpuChat,
    devices: DEVICES,
    placedName,
    placedPrompt,
    prepare: (page) => prepareTab(page, locale, token),
    async stop() {
      await desk.stop();
      await gpu.stop();
      releaseSandbox(sandbox);
    },
  };
}
