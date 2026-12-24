#!/usr/bin/env node
// Starts the bundled server the way it ships and calls the routes whose code loads lazily, so a module
// the bundle cannot load fails here and not on a person's machine. 0.24.0 shipped a harness engine the
// desktop's server.mjs could not load ("Cannot find module './impl/format'"): every test ran on source
// (docs/decisions/test-the-bundle.md). scripts/bundle-guard.mjs reads the bundle's text; this runs it.
//
//   node scripts/bundle-smoke.mjs [dist-dir] [--entry server.mjs|api.mjs]
//
// dist-dir is apps/api/dist by default, and the entry the desktop's server.mjs. The bundles are copied
// into a scratch directory outside the checkout first, as every artifact ships them, so nothing can be
// resolved from a node_modules above them. The server listens on loopback only, with a token and its
// LAN listener bound to 127.0.0.1, in data, workspace and home directories of its own, removed after.
//
// What it calls, one per lazy `import()` in packages/core, packages/mcp and apps/api:
//   - the harness engine (@yeyo11/harnessed, packages/core/src/harnesses/harnessed.ts): a library built
//     in the scratch directory (e2e/harness-library/library.mjs, no network), saved, browsed and read,
//     then a git repository imported as a project, its harness view, a detected path and a plan;
//   - the LAN certificate (@peculiar/x509 and reflect-metadata, packages/core/src/lan-tls.ts): the
//     listener makes one when it starts, and /api/lan says whether it listens;
//   - run_query's QuickJS sandbox (packages/mcp/src/sandbox.ts): mcp.mjs over stdio, one query.
// Any 5xx, any refusal it did not expect, or a body that names a module load error fails the run.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLibrary, git, HARNESS } from '../e2e/harness-library/library.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const entryAt = args.indexOf('--entry');
const entry = entryAt >= 0 ? (args[entryAt + 1] ?? '') : 'server.mjs';
const positional = args.filter((arg, i) => !arg.startsWith('--') && (entryAt < 0 || i !== entryAt + 1));
const dist = resolve(positional[0] ?? join(root, 'apps/api/dist'));
if (!['server.mjs', 'api.mjs'].includes(entry)) throw new Error(`bundle-smoke: --entry is server.mjs or api.mjs, got ${entry}`);
if (!existsSync(join(dist, entry)) || !existsSync(join(dist, 'mcp.mjs'))) throw new Error(`bundle-smoke: no ${entry} and mcp.mjs in ${dist}; bundle first (pnpm --filter @claudio/api bundle)`);

/** What a module that failed to load says, in Node's words or esbuild's runtime require shim's */
const LOAD_ERROR = /Cannot find (module|package)|ERR_MODULE_NOT_FOUND|could not be loaded|Dynamic require of .{1,200}? is not supported|__dirname is not defined|ENOENT[^"]*\.(js|mjs|cjs|json)\b/i;

const started = Date.now();
const scratch = mkdtempSync(join(tmpdir(), 'claudio-bundle-smoke-'));
const app = join(scratch, 'app');
const failures = [];
let server = null;
let serverLog = '';

/** Stops the server and waits for it, so it writes nothing more into the directory removed after it */
async function finish(code) {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise((done) => server.once('exit', done));
    server.kill('SIGKILL');
    await exited;
  }
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void finish(130));

function check(name, ok, detail) {
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `\n    ${detail}`}`);
  if (!ok) failures.push(name);
}

// The bundles as they ship: the .mjs files and the staged node_modules (node-pty), nothing else
mkdirSync(app);
for (const name of readdirSync(dist)) if (name.endsWith('.mjs') || name === 'node_modules') cpSync(join(dist, name), join(app, name), { recursive: true });

const dirs = Object.fromEntries(['data', 'workspace', 'home', 'claude'].map((name) => [name, join(scratch, name)]));
for (const dir of Object.values(dirs)) mkdirSync(dir);
const library = createLibrary(join(scratch, 'library'));
const repo = join(dirs.workspace, 'smoke-repo');
mkdirSync(repo);
git(repo, 'init', '-q', '-b', 'main');
writeFileSync(join(repo, 'README.md'), '# smoke\n');
git(repo, 'add', '.');
git(repo, 'commit', '-q', '-m', 'init');

const token = randomBytes(24).toString('hex');
server = spawn(process.execPath, [join(app, entry)], {
  cwd: app,
  env: {
    PATH: process.env.PATH,
    HOME: dirs.home,
    HOST: '127.0.0.1',
    PORT: '0',
    // api.mjs announces where it listens only in its info log
    LOG_LEVEL: entry === 'api.mjs' ? 'info' : 'error',
    CLAUDIO_DATA_DIR: dirs.data,
    CLAUDIO_WORKSPACE_DIR: dirs.workspace,
    CLAUDE_CONFIG_DIR: dirs.claude,
    // No CLI to find, start or update: nothing here runs a turn
    CLAUDE_BIN: '/nonexistent/claude',
    CLAUDIO_CLI_UPDATE_CHECK: 'off',
    CLAUDIO_UPDATE_CHECK: 'off',
    CLAUDIO_TUNNEL: 'off',
    // A token, so the LAN listener may start, bound to loopback only: it makes the certificate
    CLAUDIO_AUTH_MODE: 'token',
    CLAUDIO_AUTH_TOKEN: token,
    CLAUDIO_LAN: 'on',
    CLAUDIO_LAN_PORT: '0',
    CLAUDIO_LAN_BIND: '127.0.0.1',
    // What the desktop sets; server.mjs then skips the login shell it runs to learn the PATH
    CLAUDIO_DESKTOP_TOKEN: randomBytes(24).toString('hex'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (chunk) => (serverLog += chunk.toString('utf8')));
server.stderr.on('data', (chunk) => (serverLog += chunk.toString('utf8')));

/** server.mjs prints CLAUDIO_READY with its URL; api.mjs logs where it listens */
const base = await new Promise((done, fail) => {
  const timer = setTimeout(() => fail(new Error(`the bundle did not start within 60 s:\n${serverLog}`)), 60_000);
  const look = () => {
    const ready = /CLAUDIO_READY (\{.*\})/.exec(serverLog);
    const listening = /"msg":"Server listening at (http:\/\/127\.0\.0\.1:\d+)"/.exec(serverLog);
    const url = ready ? JSON.parse(ready[1]).url : listening?.[1];
    if (!url) return;
    clearTimeout(timer);
    done(url);
  };
  server.stdout.on('data', look);
  server.stderr.on('data', look);
  server.on('exit', (code) => {
    clearTimeout(timer);
    fail(new Error(`the bundle exited with ${String(code)} before it listened:\n${serverLog}`));
  });
}).catch((err) => {
  console.error(`✗ ${entry} starts\n${err instanceof Error ? err.message : String(err)}`);
  return finish(1);
});
console.log(`✓ ${entry} starts from a directory of its own (${((Date.now() - started) / 1000).toFixed(1)} s)`);

async function call(method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON; the text is what is checked
  }
  return { status: res.status, text, json };
}

/** A route that must answer 2xx with no module load error in its body, and `expect` true of its JSON */
async function route(name, method, path, body, expect = () => true) {
  const res = await call(method, path, body);
  const loadError = LOAD_ERROR.exec(res.text);
  const ok = res.status >= 200 && res.status < 300 && !loadError && expect(res.json);
  check(`${method} ${path.replace(/\?.*/, '').replace(/\/projects\/[0-9a-f-]{36}/, '/projects/:id')}: ${name}`, ok, `${String(res.status)} ${res.text.slice(0, 600)}`);
  return res.json;
}

// ---------- the harness engine ----------
await route('the libraries are listed', 'GET', '/harness-libraries', undefined, (b) => Array.isArray(b?.libraries));
await route('the engine loads and reads a library', 'PUT', '/harness-libraries', { libraries: [{ url: library.dir, waitDays: 0 }] }, (b) => b?.libraries?.[0]?.namespace === 'e2e');
await route("the library's harness is browsable", 'GET', '/harnesses', undefined, (b) => b?.harnesses?.some((h) => h.id === HARNESS));
await route('a harness is read with its manifest', 'GET', `/harnesses/${HARNESS}`, undefined, (b) => b !== null && typeof b === 'object');
const project = await route('a git repository is imported as a project', 'POST', '/projects/import', { path: repo }, (b) => typeof b?.id === 'string');
if (project?.id) {
  const id = encodeURIComponent(project.id);
  await route("the project's harness view", 'GET', `/projects/${id}/harnesses`, undefined, (b) => b?.git === true && Array.isArray(b.errors) && b.errors.length === 0);
  await route('a harness is planned for it', 'POST', `/projects/${id}/harnesses/plan`, { op: 'apply', harness: HARNESS }, (b) => Array.isArray(b?.files) && b.files.length > 0);
}
await route('a path is detected', 'GET', `/harnesses/detect?path=${encodeURIComponent(repo)}`, undefined, (b) => b?.git === true);

// ---------- the LAN certificate ----------
{
  let lan = null;
  for (let i = 0; i < 40; i += 1) {
    lan = (await call('GET', '/lan')).json;
    if (lan?.state && lan.state !== 'off' && lan.state !== 'starting') break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const text = JSON.stringify(lan);
  check('GET /lan: the listener made its certificate and listens', lan?.state === 'listening' && !LOAD_ERROR.test(text), text.slice(0, 600));
}

// ---------- run_query's sandbox, in mcp.mjs ----------
{
  const mcp = spawn(process.execPath, [join(app, 'mcp.mjs')], {
    cwd: app,
    env: { PATH: process.env.PATH, HOME: dirs.home, CLAUDIO_API_URL: `${base}/api`, CLAUDIO_API_TOKEN: token },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  const waiting = new Map();
  mcp.stdout.on('data', (chunk) => {
    out += chunk.toString('utf8');
    let nl;
    while ((nl = out.indexOf('\n')) >= 0) {
      const line = out.slice(0, nl);
      out = out.slice(nl + 1);
      try {
        const msg = JSON.parse(line);
        waiting.get(msg.id)?.(msg);
      } catch {
        // a line that is no message
      }
    }
  });
  mcp.stderr.on('data', (chunk) => (err += chunk.toString('utf8')));
  let next = 1;
  const rpc = (method, params) =>
    new Promise((done, fail) => {
      const id = next++;
      const timer = setTimeout(() => fail(new Error(`${method}: no answer within 30 s\n${err}`)), 30_000);
      waiting.set(id, (msg) => {
        clearTimeout(timer);
        done(msg);
      });
      mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  try {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bundle-smoke', version: '1' } });
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const answer = await rpc('tools/call', { name: 'run_query', arguments: { code: "const projects = await api.get('/projects'); return { ok: projects !== null && typeof projects === 'object' };" } });
    const text = JSON.stringify(answer);
    check('mcp.mjs run_query: the QuickJS sandbox runs a query', answer.result !== undefined && answer.result.isError !== true && /\\"ok\\":true|"ok":true/.test(text) && !LOAD_ERROR.test(text), `${text.slice(0, 600)}\n${err.slice(0, 600)}`);
  } catch (error) {
    check('mcp.mjs run_query: the QuickJS sandbox runs a query', false, error instanceof Error ? error.message : String(error));
  } finally {
    mcp.kill();
  }
}

// A load error the routes caught and logged still counts
const logged = LOAD_ERROR.exec(serverLog);
check("the server's log names no module load error", !logged, logged ? serverLog.slice(Math.max(0, logged.index - 300), logged.index + 300) : '');

const secs = ((Date.now() - started) / 1000).toFixed(1);
if (failures.length > 0) {
  console.error(`\nbundle-smoke: ${String(failures.length)} check(s) failed on ${entry} (${secs} s)`);
  await finish(1);
}
console.log(`\nbundle-smoke: ${entry} and mcp.mjs pass (${secs} s)`);
await finish(0);
