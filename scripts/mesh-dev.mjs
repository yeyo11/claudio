#!/usr/bin/env node
// Two persons sharing a project, on this checkout, for UI work and /ui-review of the shared-project
// screens (docs/mesh-fake-daemon.md). Never the owner's data: every directory is a fresh temporary
// one, `claude` is the e2e fake, and the mesh is the fake daemon over one shared store.
//
//   node scripts/mesh-dev.mjs [--yeyo 8807] [--ana 8808] [--web 5191] [--no-web] [--no-seed]
//
// Starts the API of "Yeyo" (and a Vite web server aimed at it) and the API of "Ana", then seeds
// through their APIs: both persons; a project "claudio" cloned from one repository on both, shared by
// Yeyo and joined by Ana; a phantom third person, Rubén; items assigned to one, two and three people;
// a live claim of Ana's chat; Rubén's device off; a message from Ana's agent waiting in a chat of
// Yeyo's; a decision Ana proposed that waits for Yeyo's approval; and Rubén syncing the GitLab tracker.
// Prints the URLs and keeps running until Ctrl-C, when it stops everything and removes the directories.
//
// Screenshots: `node scripts/ui-check.mjs --base http://localhost:5191 --route <route>`.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPerson, itemOn, ownPhantomDevice, phantom, repoPair, until, VAULT_KEY } from '../e2e/specs/mesh-shared.mjs';
import { appendOps, createProject, ensureShared, launcherOf, inviteToProject, joinProject, readPhantomClaims, writePhantomClaims } from '../packages/core/test/fixtures/fake-mesh-shared.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 && argv[at + 1] ? Number(argv[at + 1]) : fallback;
};
const ports = { yeyo: option('yeyo', 8807), ana: option('ana', 8808), web: option('web', 5191) };
const withWeb = !argv.includes('--no-web');
const seed = !argv.includes('--no-seed');

const base = mkdtempSync(join(tmpdir(), 'claudio-mesh-dev-'));
const store = { dir: ensureShared(join(base, 'shared')) };
const children = [];

function stop() {
  for (const child of children) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // gone already
    }
  }
  setTimeout(() => {
    rmSync(base, { recursive: true, force: true });
    process.exit(0);
  }, 1500);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

function apiAt(url) {
  const client = {
    async request(method, path, body) {
      const res = await fetch(`${url}/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    get: (path) => client.request('GET', path),
    put: (path, body) => client.request('PUT', path, body),
    post: (path, body) => client.request('POST', path, body),
    del: (path) => client.request('DELETE', path),
  };
  return client;
}

/** One Claudio of the pair: its own directories, the fake CLI and the fake daemon over the shared store */
async function server(name, port) {
  const home = join(base, name);
  const dirs = { configDir: join(home, 'claude'), workspaceDir: join(home, 'workspace'), dataDir: join(home, 'data') };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dirs.dataDir, 'app-settings.json'), `${JSON.stringify({ setupSeen: true }, null, 2)}\n`);
  const fakeCli = join(root, 'e2e', 'fake-cli');
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    LOG_LEVEL: 'error',
    CLAUDIO_WORKSPACE_DIR: dirs.workspaceDir,
    CLAUDIO_DATA_DIR: dirs.dataDir,
    CLAUDE_CONFIG_DIR: dirs.configDir,
    CLAUDIO_AUTH_MODE: 'none',
    CLAUDIO_UPDATE_CHECK: 'off',
    CLAUDIO_TUNNEL: 'off',
    CLAUDIO_LAN: 'off',
    PATH: [fakeCli, process.env.PATH].filter(Boolean).join(delimiter),
    CLAUDE_BIN: join(fakeCli, 'claude'),
    CLAUDIO_FAKE_CLI_LOG: join(home, 'fake-cli.jsonl'),
    CLAUDIO_MESH_BIN: launcherOf(store.dir),
    CLAUDIO_SECRET_KEY: VAULT_KEY,
    FAKE_STATE_DIR: dirs.dataDir,
  };
  delete env.CLAUDIO_API_URL;
  delete env.CLAUDIO_API_TOKEN;
  delete env.CLAUDIO_CHAT_ID;
  delete env.CLAUDIO_WEB_DIST;
  const url = `http://127.0.0.1:${port}`;
  const api = apiAt(url);
  let child = null;
  const start = async () => {
    child = spawn('pnpm', ['--filter', '@claudio/api', 'start'], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'], detached: true });
    child.stderr.on('data', (chunk) => process.stderr.write(`[${name}] ${chunk}`));
    children.push(child);
    await until(async () => (await api.get('/system')).status === 200, `${name}'s API on ${port}`, 90_000);
  };
  const stopOne = async () => {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      return;
    }
    await until(async () => {
      try {
        await fetch(`${url}/api/system`);
        return false;
      } catch {
        return true;
      }
    }, `${name}'s API stopped`, 30_000);
  };
  await start();
  return { name, url, api, dirs, start, stop: stopOne };
}

async function web(apiPort, port) {
  const env = { ...process.env, VITE_API_TARGET: `http://127.0.0.1:${apiPort}` };
  const child = spawn('pnpm', ['--filter', '@claudio/web', 'exec', 'vite', '--port', String(port), '--strictPort'], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  child.stderr.on('data', (chunk) => process.stderr.write(`[web] ${chunk}`));
  children.push(child);
  await until(async () => (await fetch(`http://127.0.0.1:${port}`)).ok, `the web on ${port}`, 90_000);
}

/*
 * The routes that make the person key sign (sharing, an invite, the owner's rules) refuse a request
 * from a process an agent started, whatever the key (apps/api/src/security.ts), and this script is
 * often run by one. So the shared project is seeded the way a fixture is: written into the fake's
 * store and into each Claudio's `shared-projects.json` while the servers are down, then read by both
 * cores when they start again. Nothing is signed on anyone's behalf; the fake's keys sign nothing.
 */
async function seedPair(yeyo, ana) {
  const me = await createPerson(yeyo, 'Yeyo', 'PC-Yeyo');
  const her = await createPerson(ana, 'Ana', 'PC-Ana');
  const projects = await repoPair(store, { yeyo, ana }, 'claudio');
  const bare = join(store.dir, 'repos', 'claudio.git');
  const ruben = phantom(store, 'Rubén', 'PC-Rubén', { kind: 'laptop' });
  const shared = createProject(store.dir, { name: 'claudio', remote: bare, person: me.person, personName: 'Yeyo', device: me.device, deviceName: 'PC-Yeyo' });
  const meshProject = shared.id;
  inviteToProject(store.dir, meshProject, { person: her.person, name: 'Ana', role: 'member' });
  inviteToProject(store.dir, meshProject, { person: ruben.person, name: 'Rubén', role: 'member' });
  joinProject(store.dir, meshProject, { person: her.person, device: her.device, deviceName: 'PC-Ana', remote: bare });
  ruben.join(meshProject);
  const asYeyo = { person: me.person, device: me.device, chat: null };
  // Two approvals bind a decision: one Ana proposes waits for Yeyo's
  appendOps(store.dir, meshProject, [{ type: 'project.approval', approvers: 'members', people: [], required: 2 }], asYeyo);
  const create = (title, assignees, status = 'todo') => appendOps(store.dir, meshProject, [{ type: 'item.create', fields: { title, type: 'task', status, priority: 'medium', assignees } }], asYeyo).out[0].item;
  const presence = create('Member presence on the board', [me.person, her.person, ruben.person], 'in_progress');
  create('Migrate members to the new schema', [her.person, me.person], 'in_progress');
  create('Review the date parser', [me.person]);
  create('Translate the API errors', []);
  appendOps(store.dir, meshProject, [{ type: 'item.create', fields: { title: 'The FAB covers the last row', type: 'bug', status: 'todo', priority: 'high', assignees: [her.person] } }], { person: her.person, device: her.device, chat: null });
  // Each Claudio maps the shared project onto its own checkout, as sharing and joining would
  const since = new Date().toISOString();
  for (const [peer, project] of [[yeyo, projects.yeyo], [ana, projects.ana]]) {
    await peer.stop();
    writeFileSync(join(peer.dirs.dataDir, 'shared-projects.json'), `${JSON.stringify({ v: 1, projects: { [project.id]: { meshProject, since } } }, null, 2)}\n`);
    await peer.start();
  }
  await itemOn(ana, projects.ana.id, 'Member presence on the board', 60_000);
  await itemOn(yeyo, projects.yeyo.id, 'The FAB covers the last row', 60_000);
  // Ana's chat holds the first item: a claim her Claudio renews, as the fakes do for a listed one
  const claims = readPhantomClaims(store.dir);
  claims.push({ target: { project: meshProject, kind: 'item', id: presence }, holder: { person: her.person, device: her.device, chat: 'chat-ana-backend' }, sinceMs: Date.now() - 12 * 60_000 });
  writePhantomClaims(store.dir, claims);
  appendOps(store.dir, meshProject, [{ type: 'claim', item: presence, ttlMs: 180_000 }], { person: her.person, device: her.device, chat: 'chat-ana-backend' });
  ruben.online(false);
  // A chat of Yeyo's in the project, and a message from Ana's agent that waits in it (wake policy off)
  const chat = (await yeyo.api.post('/chats', { prompt: 'Look into why the notifications do not arrive', cwd: projects.yeyo.path })).body;
  if (chat?.id) {
    appendOps(store.dir, meshProject, [{ type: 'message', to: me.person, toChat: chat.id, text: 'I hold AGN-12 until 12:00; if you need it, tell me first.', agent: 'backend' }], { person: her.person, device: her.device, chat: 'chat-ana-backend' });
  }
  await ana.api.post(`/projects/${projects.ana.id}/journal`, { kind: 'decision', title: 'Device marks carry the kind glyph', decided: 'The kind glyph inside the monogram, in the device colour.', context: 'With four devices two PCs looked the same by initials.' });
  ruben.ownTracker(meshProject, { tracker: 'gitlab-issues', scope: 'inmoseo/claudio', host: null });
  await seedMyDevices(yeyo, me, projects.yeyo);
  return { projects, chat };
}

/*
 * My devices (docs/my-devices-channel.md): the tab exists for a repository with a remote that has a host,
 * on a device whose person has another one. Yeyo gets a phantom laptop of his own and an `upstream` with a
 * host, and the space a post of his and a reply, so the tab and the Tú page's card have something to show.
 */
async function seedMyDevices(yeyo, me, project) {
  execFileSync('git', ['remote', 'add', 'upstream', 'https://git.example.test/yeyo/claudio.git'], { cwd: project.path, stdio: 'pipe' });
  ownPhantomDevice(store, { person: me.person, personName: 'Yeyo' }, 'Portátil de Yeyo');
  await yeyo.stop();
  await yeyo.start();
  try {
    await until(async () => {
      const res = await yeyo.api.get(`/projects/${project.id}/my-devices`);
      if (res.status === 200) return true;
      throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
    }, 'the space of the repository on Yeyo', 30_000);
    const root = await yeyo.api.post(`/projects/${project.id}/my-devices`, { text: 'Parser refactor: I take the lexer today; the tests stay on the laptop.' });
    if (root.body?.op) await yeyo.api.post(`/projects/${project.id}/my-devices`, { text: 'The lexer is merged; rebase the tests on it.', replyTo: root.body.op });
  } catch (error) {
    console.error(`my devices not seeded: ${error.message}`);
  }
}

const yeyo = await server('yeyo', ports.yeyo);
const ana = await server('ana', ports.ana);
if (withWeb) await web(ports.yeyo, ports.web);
let seeded = null;
if (seed) {
  try {
    seeded = await seedPair(yeyo, ana);
  } catch (error) {
    console.error(`seeding failed: ${error.message}`);
  }
}
console.log(`mesh-dev ready (data under ${base})`);
console.log(`  Yeyo  API ${yeyo.url}${withWeb ? `  web http://localhost:${ports.web}` : ''}`);
console.log(`  Ana   API ${ana.url}  (web: VITE_API_TARGET=${ana.url} pnpm --filter @claudio/web exec vite --port <port>)`);
console.log(`  shared store ${store.dir}`);
if (seeded) console.log(`  project ${seeded.projects.yeyo.id} (Yeyo) / ${seeded.projects.ana.id} (Ana)${seeded.chat?.id ? `, chat ${seeded.chat.id}` : ''}`);
console.log('Ctrl-C stops both and removes the directories.');
