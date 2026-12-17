// The harness's own test: `node --test e2e/harness.test.mjs` (needs `pnpm build` first, like the suite).
// It runs the real runner against specs that hang, crash or wait for a signal, and proves that no
// Chrome and no server outlives the run. Each run gets its own TMPDIR, so the sandbox, the Chrome
// profile and every process's command line can be told apart from anyone else's browser; the test
// only looks at processes, it never kills by pattern (the runner kills by the PID it started).
// The shard tests run the runner with E2E_SHARD=k/N and E2E_SHARDS=N over probe specs (e2e/shards.test.mjs
// covers the split itself, without a browser).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHROME_START_LIMIT_MS, describePage, networkRecorder, waitForDebuggingPort } from './driver.mjs';
import { groupAlive, killGroup } from './processes.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

const here = dirname(fileURLToPath(import.meta.url));
const runner = join(here, 'run.mjs');
const linux = existsSync('/proc/self/cmdline');
const skip = linux ? false : 'needs /proc to look for leftover processes';

/** PIDs whose command line contains `needle`: the way to see a leftover browser without a pattern kill. */
function processesMatching(needle) {
  const found = [];
  for (const entry of readdirSync('/proc').filter((e) => /^\d+$/.test(e))) {
    try {
      if (readFileSync(`/proc/${entry}/cmdline`, 'utf8').includes(needle)) found.push(Number(entry));
    } catch {
      // gone already
    }
  }
  return found;
}
const alive = (pids) => pids.filter((pid) => {
  try {
    // a zombie is a finished process nobody has waited for
    return !readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\)\s+/s, '').startsWith('Z');
  } catch {
    return false;
  }
});

// Four ports per run: a sharded run takes E2E_PORT and the ones after it
const PORTS_PER_RUN = 4;
// E2E_HARNESS_PORT pins the first one, for a machine where only some ports are free to take
let nextPort = Number(process.env.E2E_HARNESS_PORT) || 8900 + (process.pid % 25) * PORTS_PER_RUN * 2;

/**
 * Runs the real runner over one spec, or over `specs` (file name → source). `beforeEnd(ctx)` is
 * called once the spec says it started (a file it writes), while the browser is up. `timings` is the
 * run's e2e/timings.json (the runner reads it beside its specs directory); `env` may name files in
 * the run's directory as `DIR/...`, which `after(dir)` reads before the directory is removed.
 */
async function run({ spec, specs: sources = { 'probe.spec.mjs': spec }, env = {}, beforeEnd, timings, after }) {
  const dir = mkdtempSync(join(resolve(tmpdir()), 'claudio-harness-test-'));
  const tmp = join(dir, 'tmp');
  const specs = join(dir, 'specs');
  mkdirSync(tmp);
  mkdirSync(specs);
  if (timings) writeFileSync(join(dir, 'timings.json'), JSON.stringify(timings));
  env = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.replace(/^DIR\//, `${dir}/`)]));
  const started = Date.now();
  const ready = join(dir, 'ready');
  for (const [name, source] of Object.entries(sources)) writeFileSync(join(specs, name), source.replaceAll('READY', JSON.stringify(ready)));
  const port = nextPort;
  nextPort += PORTS_PER_RUN;
  const child = spawn(process.execPath, [runner], {
    // A shard set for the job that runs this test (CI's matrix) is not the test's to inherit
    env: { ...process.env, E2E_ALLOW_LOCAL: '1', E2E_SHARD: '', E2E_SHARDS: '', TMPDIR: tmp, E2E_SPECS_DIR: specs, E2E_PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const exited = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal })));
  const profiles = () => processesMatching(join(tmp, 'claudio-e2e-chrome-'));
  let during = [];
  if (beforeEnd) {
    // Booting a whole wrapper and a browser takes well over 30 s when CI runs the other suites beside
    // it; what this test is about is what happens after the spec starts, so it waits for that, not
    // for a fast machine. The runner bounds each start itself (the API's and Chrome's), so this wait
    // outlasts both, and a runner that exits before its spec started is reported at once
    let gone = false;
    exited.then(() => (gone = true));
    const waitingSince = Date.now();
    while (!existsSync(ready) && !gone && Date.now() - waitingSince < START_WAIT_MS) await sleep(100);
    if (!existsSync(ready) && !gone) child.kill('SIGTERM');
    assert.ok(existsSync(ready), `the spec never started${gone ? ' (the runner exited)' : ''}:\n${output}`);
    during = alive(profiles());
    await beforeEnd({ child, output: () => output });
  }
  let giveUp;
  const result = await Promise.race([exited, new Promise((r) => (giveUp = setTimeout(() => r({ code: 'harness-test-timeout' }), 90_000)))]);
  clearTimeout(giveUp);
  if (result.code === 'harness-test-timeout') {
    // The runner itself failed to stop: this is what the test exists to catch, but do not leave it running
    killGroup(child.pid);
    assert.fail(`the runner outlived its limits:\n${output}`);
  }
  const answering = await Promise.all(Array.from({ length: PORTS_PER_RUN }, (_, i) => fetch(`http://127.0.0.1:${port + i}/api/system`).then(() => true, () => false)));
  const survivors = { chrome: alive(profiles()), server: answering.some(Boolean) };
  const sandboxLeft = readdirSync(tmp).filter((e) => e.startsWith('claudio-e2e-') && !e.startsWith('claudio-e2e-chrome-'));
  const seconds = (Date.now() - started) / 1000;
  try {
    after?.(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { ...result, output, during, survivors, sandboxLeft, seconds };
}

/** Longer than the runner's own limits on the API's start and on Chrome's, 120 s each, together */
const START_WAIT_MS = 300_000;

const hang = `export default async () => { (await import('node:fs')).writeFileSync(READY, ''); await new Promise(() => {}); };`;

test('killGroup ends a whole process group, and only that one', { skip }, async () => {
  const leader = spawn('sh', ['-c', 'sleep 60 & sleep 60 & wait'], { detached: true, stdio: 'ignore' });
  const bystander = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  await sleep(300);
  assert.ok(groupAlive(leader.pid));
  killGroup(leader.pid, { graceMs: 1000 });
  assert.equal(groupAlive(leader.pid), false);
  assert.ok(groupAlive(bystander.pid), 'a process in another group is left alone');
  killGroup(bystander.pid);
  assert.equal(groupAlive(bystander.pid), false);
  killGroup(undefined);
});

test('a spec that hangs trips its limit and leaves no browser or server behind', { skip }, async () => {
  const r = await run({ spec: hang, beforeEnd: () => {}, env: { E2E_SPEC_TIMEOUT: '2500' } });
  assert.equal(r.code, 1);
  assert.match(r.output, /probe\.spec\.mjs took longer than 2\.5s/);
  assert.ok(r.during.length > 0, 'a Chrome was running while the spec hung');
  assert.deepEqual(r.survivors, { chrome: [], server: false });
  assert.deepEqual(r.sandboxLeft, []);
});

test('a spec that blocks the event loop is stopped by the watchdog, by name, and leaves no browser or server behind', { skip }, async () => {
  // No timer of the runner can fire: only the watchdog, in another process, can end this one
  const blocking = `export default async () => { (await import('node:fs')).writeFileSync(READY, ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); };`;
  const r = await run({ spec: blocking, beforeEnd: () => {}, env: { E2E_SPEC_TIMEOUT: '600000', E2E_STALL_TIMEOUT: '4000' } });
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /watchdog: the runner's event loop has not run for \d+\.\d s .*in spec probe\.spec\.mjs, running for/);
  assert.match(r.output, /the processes of the run/);
  assert.match(r.output, /spec probe\.spec\.mjs: started \(limit \d+ s\)/, 'the log names the phase as it begins');
  assert.ok(r.during.length > 0);
  assert.deepEqual(r.survivors, { chrome: [], server: false });
  assert.deepEqual(r.sandboxLeft, []);
});

test('the run limit stops a run even when every spec is within its own', { skip }, async () => {
  // The run limit counts from the runner's start, the API's boot included, and that boot has taken
  // more than 12 s on a loaded machine: the limit has to leave the spec time to start at all
  const r = await run({ spec: hang, beforeEnd: () => {}, env: { E2E_SPEC_TIMEOUT: '600000', E2E_TIMEOUT: '45000' } });
  assert.equal(r.code, 1);
  assert.match(r.output, /the e2e run exceeded 45s/);
  assert.ok(r.during.length > 0);
  assert.deepEqual(r.survivors, { chrome: [], server: false });
});

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  test(`${signal} closes the browser and the server`, { skip }, async () => {
    const r = await run({ spec: hang, env: { E2E_SPEC_TIMEOUT: '600000' }, beforeEnd: ({ child }) => child.kill(signal) });
    assert.equal(r.code, code);
    assert.ok(r.during.length > 0);
    assert.deepEqual(r.survivors, { chrome: [], server: false });
    assert.deepEqual(r.sandboxLeft, []);
  });
}

test('an uncaught exception closes the browser and the server', { skip }, async () => {
  const spec = `export default async () => { (await import('node:fs')).writeFileSync(READY, ''); setTimeout(() => { throw new Error('boom'); }, 200); await new Promise(() => {}); };`;
  const r = await run({ spec, env: { E2E_SPEC_TIMEOUT: '600000' }, beforeEnd: () => {} });
  assert.equal(r.code, 1);
  assert.match(r.output, /boom/);
  assert.deepEqual(r.survivors, { chrome: [], server: false });
});

test('only a spec that asks for the fake CLI gets it, after every other spec', { skip }, async () => {
  // Each says which CLI the server it talks to detected; the fake one is named first but must run last
  const probe = (name, fake) =>
    `${fake ? 'export const fakeCli = true;\n' : ''}export default async ({ api, fakeCli }) => {` +
    ` const { body } = await api.get('/system?refresh=1');` +
    ` console.log('CLI ${name} ' + JSON.stringify({ path: body.cli.path, version: body.cli.version, context: Boolean(fakeCli) })); };`;
  // One shard: the order and the restart are what a single process does
  const r = await run({ specs: { 'a-fake.spec.mjs': probe('a-fake', true), 'b-real.spec.mjs': probe('b-real', false) }, env: { E2E_SHARDS: '1' } });
  assert.equal(r.code, 0, r.output);
  const seen = [...r.output.matchAll(/^CLI (\S+) (.+)$/gm)].map(([, name, json]) => ({ name, ...JSON.parse(json) }));
  assert.deepEqual(seen.map((s) => s.name), ['b-real', 'a-fake']);
  const [real, fake] = seen;
  assert.equal(fake.path, join(here, 'fake-cli', 'claude'));
  assert.match(fake.version, /-fake$/);
  assert.equal(fake.context, true);
  assert.notEqual(real.path, fake.path);
  assert.equal(real.context, false);
  assert.match(r.output, /restarting the server with the fake CLI/);
  assert.deepEqual(r.survivors, { chrome: [], server: false });
});

test('a failing spec still ends the run cleanly', { skip }, async () => {
  const r = await run({ spec: `export default () => { throw new Error('nope'); };` });
  assert.equal(r.code, 1);
  assert.match(r.output, /nope/);
  assert.deepEqual(r.survivors, { chrome: [], server: false });
});

// ---------- peers: the other wrappers of a Collaborators spec ----------

/** A spec with two peers that says where they are, and whether each is a wrapper of its own on loopback-only Collaborators */
const peerProbe = (body = '') =>
  `export const peers = ['ben', 'cleo'];\n` +
  `export default async ({ api, peers, page }) => {` +
  ` const seen = {};` +
  ` for (const [name, peer] of Object.entries(peers)) {` +
  `   const health = await peer.api.get('/health');` +
  `   const collab = await peer.api.get('/collaborators');` +
  `   seen[name] = { port: peer.port, health: health.status, collab: collab.body?.connection, data: peer.dirs.dataDir, own: peer.baseUrl !== api.baseUrl };` +
  ` }` +
  ` await peers.ben.page.goto('/collaborators', 300);` +
  ` seen.at = await page.eval('return location.port');` +
  ` console.log('PEERS ' + JSON.stringify(seen)); ${body} };`;
const peerPorts = (output) => {
  const line = /^PEERS (.+)$/m.exec(output);
  return line ? Object.values(JSON.parse(line[1])).flatMap((p) => (p && typeof p === 'object' ? [p.port] : [])) : [];
};
const answers = (port) => fetch(`http://127.0.0.1:${port}/api/health`).then(() => true, () => false);

test('a spec that asks for peers gets a wrapper of its own per name, and none outlives the run', { skip }, async () => {
  const r = await run({ specs: { 'peers.spec.mjs': peerProbe() }, env: { E2E_SHARDS: '1' } });
  assert.equal(r.code, 0, r.output);
  const seen = JSON.parse(/^PEERS (.+)$/m.exec(r.output)?.[1] ?? 'null');
  assert.ok(seen, r.output);
  for (const name of ['ben', 'cleo']) {
    assert.equal(seen[name].health, 200);
    assert.equal(seen[name].own, true);
    // Off until a spec turns it on; the environment only says how it binds
    assert.equal(seen[name].collab, 'off');
  }
  assert.notEqual(seen.ben.data, seen.cleo.data);
  assert.notEqual(seen.ben.port, seen.cleo.port);
  assert.equal(seen.at, String(seen.ben.port), "the peer's page is the same tab, on the peer's origin");
  assert.deepEqual(r.survivors, { chrome: [], server: false });
  assert.deepEqual(r.sandboxLeft, []);
  for (const port of peerPorts(r.output)) assert.equal(await answers(port), false, `the peer on ${port} was stopped`);
});

test('SIGTERM during a spec with peers stops the peers too', { skip }, async () => {
  const spec = peerProbe(`(await import('node:fs')).writeFileSync(READY, ''); await new Promise(() => {});`);
  let ports = [];
  const r = await run({
    specs: { 'peers.spec.mjs': spec },
    env: { E2E_SHARDS: '1', E2E_SPEC_TIMEOUT: '600000' },
    beforeEnd: async ({ child, output }) => {
      ports = peerPorts(output());
      assert.equal(ports.length, 2, output());
      assert.deepEqual(await Promise.all(ports.map(answers)), [true, true], 'both peers answer while the spec runs');
      child.kill('SIGTERM');
    },
  });
  assert.equal(r.code, 143, r.output);
  assert.deepEqual(r.survivors, { chrome: [], server: false });
  assert.deepEqual(r.sandboxLeft, []);
  for (const port of ports) assert.equal(await answers(port), false, `the peer on ${port} was stopped`);
});

test("a peer's own tab stays on the peer's origin while the main tab moves, and its console errors fail the spec", { skip }, async () => {
  const tabProbe = (extra) =>
    `export const peers = ['ben'];\n` +
    `export default async ({ page, peers: { ben } }) => {` +
    ` const tab = await ben.openTab();` +
    ` await tab.goto('/collaborators', 300);` +
    ` await tab.eval('window.__kept = true; return true');` +
    ` await page.goto('/', 300);` +
    ` const seen = { tab: await tab.eval('return location.port'), kept: await tab.eval('return window.__kept === true'), main: await page.eval('return location.port') };` +
    ` console.log('TAB ' + JSON.stringify(seen)); ${extra} };`;
  const ok = await run({ specs: { 'tab.spec.mjs': tabProbe('') }, env: { E2E_SHARDS: '1' } });
  assert.equal(ok.code, 0, ok.output);
  const seen = JSON.parse(/^TAB (.+)$/m.exec(ok.output)?.[1] ?? 'null');
  assert.ok(seen, ok.output);
  assert.notEqual(seen.tab, seen.main, "the peer's tab is on the peer's origin, the main tab on the main one");
  assert.equal(seen.kept, true, 'the main tab moving does not reload the peer tab');
  assert.deepEqual(ok.survivors, { chrome: [], server: false });

  const noisy = await run({ specs: { 'tab.spec.mjs': tabProbe(`await tab.eval("console.error('peer tab broke'); return true");`) }, env: { E2E_SHARDS: '1' } });
  assert.equal(noisy.code, 1, noisy.output);
  assert.match(noisy.output, /console errors:[\s\S]*\[ben\] peer tab broke/);
  assert.deepEqual(noisy.survivors, { chrome: [], server: false });
});

test("a peer takes the spec's own environment, its api carries the token, and stop() / start() keep its port", { skip }, async () => {
  const spec =
    `export const peers = ['remote'];\n` +
    `export const peerEnv = { remote: async ({ freePort }) => ({ CLAUDIO_AUTH_MODE: 'token', CLAUDIO_AUTH_TOKEN: 'harness-token-harness-token', LAN_PORT_PROBE: String(await freePort('tcp')) }) };\n` +
    `export default async ({ check, peers: { remote } }) => {` +
    ` const open = await fetch(remote.baseUrl + '/api/overview');` +
    ` const guarded = await remote.api.get('/overview');` +
    ` check(open.status === 401, 'the peer asks for a credential: ' + open.status);` +
    ` check(guarded.status === 200, 'its api carries the token: ' + guarded.status);` +
    ` check(/^\\d+$/.test(remote.env.LAN_PORT_PROBE), 'the free port reached the spec');` +
    ` remote.stop();` +
    ` const down = await fetch(remote.baseUrl + '/api/health').then(() => true, () => false);` +
    ` check(down === false, 'stop() takes the server down');` +
    ` await remote.start();` +
    ` check((await remote.api.get('/overview')).status === 200, 'start() brings it back with the same token and port');` +
    ` console.log('PEERS ' + JSON.stringify({ remote: { port: remote.port } })); };`;
  const r = await run({ specs: { 'guarded.spec.mjs': spec }, env: { E2E_SHARDS: '1' } });
  assert.equal(r.code, 0, r.output);
  for (const port of peerPorts(r.output)) assert.equal(await answers(port), false, `the peer on ${port} was stopped`);
  assert.deepEqual(r.survivors, { chrome: [], server: false });
});

// ---------- what a failed wait reports ----------

test('a failed wait names the console errors, the failed requests and what is still open, since the last document only', () => {
  const recorder = networkRecorder();
  recorder.mainFrame = 'main';
  const sent = (requestId, url, type = 'Fetch', frameId = 'main') => recorder.event('Network.requestWillBeSent', { requestId, frameId, type, request: { method: 'GET', url } });
  // The page being left: its requests must not speak for the next one
  sent('old-doc', 'http://h/old', 'Document');
  sent('old-404', 'http://h/old.js', 'Script');
  recorder.event('Network.responseReceived', { requestId: 'old-404', response: { status: 404 } });
  sent('old-stream', 'http://h/api/events', 'EventSource');
  // The new document, from the service worker, and what it asked for
  sent('doc', 'http://h/?project=all', 'Document');
  recorder.event('Network.loadingFailed', { requestId: 'old-stream', errorText: 'net::ERR_ABORTED', canceled: true });
  recorder.event('Network.responseReceived', { requestId: 'doc', response: { status: 200, fromServiceWorker: true } });
  recorder.event('Network.loadingFinished', { requestId: 'doc' });
  sent('chunk', 'http://h/assets/Home-abc.js', 'Script');
  recorder.event('Network.responseReceived', { requestId: 'chunk', response: { status: 404 } });
  recorder.event('Network.loadingFinished', { requestId: 'chunk' });
  sent('refused', 'http://h/api/usage', 'Fetch');
  recorder.event('Network.loadingFailed', { requestId: 'refused', errorText: 'net::ERR_CONNECTION_REFUSED' });
  sent('settings', 'http://h/api/settings/app');
  recorder.event('Network.requestWillBeSentExtraInfo', { requestId: 'settings' });
  sent('queued', 'http://h/api/projects');
  // A subframe's document is not a new page
  sent('frame', 'http://h/frame', 'Document', 'child');
  recorder.event('Log.entryAdded', { entry: { level: 'error', source: 'network', text: 'Failed to load resource: the server responded with a status of 404', url: 'http://h/assets/Home-abc.js' } });
  recorder.event('Log.entryAdded', { entry: { level: 'info', source: 'other', text: 'not worth reporting' } });
  recorder.note('Page.navigate to /x answered net::ERR_ABORTED');

  const report = describePage({
    state: { href: 'http://h/?project=all', readyState: 'complete', title: 'Claudio', worker: 'http://h/sw.js', root: '<div id="root"></div>', body: '' },
    errors: ['TypeError: boom\n    at a (x.js:1)', 'TypeError: boom\n    at a (x.js:1)'],
    network: recorder.snapshot(Date.now()),
  });
  assert.match(report, /^page: http:\/\/h\/\?project=all, readyState complete, title "Claudio", service worker http:\/\/h\/sw\.js$/m);
  assert.match(report, /^#root: <div id="root"><\/div>$/m);
  assert.equal(report.match(/TypeError: boom/g)?.length, 1, 'one line per distinct error');
  assert.match(report, /^ {2}404 GET http:\/\/h\/assets\/Home-abc\.js$/m);
  assert.match(report, /^ {2}net::ERR_CONNECTION_REFUSED GET http:\/\/h\/api\/usage$/m);
  assert.match(report, /^ {2}error \(network\) Failed to load resource: the server responded with a status of 404 http:\/\/h\/assets\/Home-abc\.js$/m);
  assert.match(report, /GET http:\/\/h\/api\/settings\/app \(Fetch, sent, no response, /);
  assert.match(report, /GET http:\/\/h\/api\/projects \(Fetch, not sent, /);
  assert.match(report, /^navigation:\n {2}Page\.navigate to \/x answered net::ERR_ABORTED$/m);
  assert.doesNotMatch(report, /old|api\/events|not worth reporting/, 'the document that was left says nothing');
});

test('a page that does not answer is reported as such, with what the network said', () => {
  const recorder = networkRecorder();
  recorder.event('Network.requestWillBeSent', { requestId: 'a', type: 'Fetch', request: { method: 'GET', url: 'http://h/api/x' } });
  const report = describePage({ state: null, errors: [], network: recorder.snapshot(Date.now()) });
  assert.match(report, /^page: did not answer within 5 s/);
  assert.match(report, /still open:\n {2}GET http:\/\/h\/api\/x \(Fetch, not sent, /);
});

/**
 * A stand-in for Chrome's start: a Node process that prints `script`'s lines on stderr, read the way
 * `launch` reads Chrome's. Its own group, so the test ends it whatever it did.
 */
function fakeChrome(script) {
  const profile = mkdtempSync(join(resolve(tmpdir()), 'claudio-fake-chrome-'));
  const chrome = spawn(process.execPath, ['-e', script, profile], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  const output = { text: '' };
  chrome.stderr.setEncoding('utf8');
  chrome.stderr.on('data', (chunk) => (output.text += chunk));
  const end = () => {
    killGroup(chrome.pid);
    rmSync(profile, { recursive: true, force: true });
  };
  return { chrome, profile, output, end };
}
const dbusNoise = `process.stderr.write('ERROR:dbus/bus.cc:405] Failed to connect to the bus\\n');`;

test("Chrome's start has the API's margin: 120 s while it lives", () => {
  assert.equal(CHROME_START_LIMIT_MS, 120_000);
});

test('a Chrome slow to expose its port is waited for while it lives, by its announcement or by its file', async () => {
  const announcing = fakeChrome(`${dbusNoise} setTimeout(() => { process.stderr.write('DevTools listening on ws://127.0.0.1:45678/devtools/browser/x\\n'); setInterval(() => {}, 1000); }, 2000);`);
  const filing = fakeChrome(
    `${dbusNoise} setTimeout(() => { require('node:fs').writeFileSync(require('node:path').join(process.argv[1], 'DevToolsActivePort'), '45679\\n/devtools/browser/y'); setInterval(() => {}, 1000); }, 2000);`,
  );
  try {
    // A limit well past the delay, as the real one is well past a cold start: what is proved is that
    // a silent, living Chrome is not given up on
    const [first, second] = await Promise.all([
      waitForDebuggingPort(announcing.chrome, { profile: announcing.profile, output: announcing.output, limitMs: 30_000 }),
      waitForDebuggingPort(filing.chrome, { profile: filing.profile, output: filing.output, limitMs: 30_000 }),
    ]);
    assert.equal(first, 45678);
    assert.equal(second, 45679);
  } finally {
    announcing.end();
    filing.end();
  }
});

test('a Chrome that exits before exposing its port is reported at once, with its code and what it printed', async () => {
  const dying = fakeChrome(`${dbusNoise} setTimeout(() => { process.stderr.write('Missing X server or $DISPLAY\\n'); process.exit(3); }, 300);`);
  const started = Date.now();
  try {
    await assert.rejects(waitForDebuggingPort(dying.chrome, { profile: dying.profile, output: dying.output, limitMs: 120_000 }), (error) => {
      assert.match(error.message, /^Chrome exited \(3\) before it exposed a debugging port\. Chrome printed:\n/);
      assert.match(error.message, /Failed to connect to the bus\nMissing X server or \$DISPLAY$/);
      return true;
    });
    // Long enough for a loaded machine, and nowhere near the limit
    assert.ok(Date.now() - started < 20_000, `reported after ${Date.now() - started} ms`);
  } finally {
    dying.end();
  }
});

test('a Chrome alive but silent past its limit fails naming the limit, the knob and what it printed', async () => {
  const silent = fakeChrome(`${dbusNoise} setInterval(() => {}, 1000);`);
  try {
    await assert.rejects(
      waitForDebuggingPort(silent.chrome, { profile: silent.profile, output: silent.output, limitMs: 1500 }),
      /^Error: Chrome did not expose a debugging port in 1\.5 s \(set E2E_CHROME_START_TIMEOUT to allow longer\)\. Chrome printed:\nERROR:dbus\/bus\.cc:405\] Failed to connect to the bus$/,
    );
  } finally {
    silent.end();
  }
});

test('a wait that times out reports the page, and a failed assertion the console errors it would have failed on', { skip }, async () => {
  // Six event streams hold every connection Chrome allows one host over HTTP/1.1, so a request
  // made after them waits in the browser and is never sent: what a page starved of connections shows.
  // The app is let finish loading first: started mid-load, the streams starve the app's own chunks
  // and reads, which fill the report's "still open" list (oldest first, 20 kept) ahead of the probe.
  // The app's own event stream holds one of the six, so five probes open is a full pool; the pause
  // lets a sixth take the last one first if the app's stream did not, so the probe is queued either way.
  const blank =
    `export default async ({ page }) => {` +
    ` await page.goto('/', 300);` +
    ` await page.waitFor("return !!document.querySelector('main')?.innerText.trim()", { label: 'the app' });` +
    ` await page.sleep(1000);` +
    ` await page.eval("console.error('the page broke'); await fetch('/api/no-such-route').catch(() => {}); window.probes = []; for (let i = 0; i < 6; i++) window.probes.push(new EventSource('/api/events?probe=' + i)); return true");` +
    ` await page.waitFor('return window.probes.filter((p) => p.readyState === 1).length >= 5', { label: 'the streams to hold the connections' });` +
    ` await page.sleep(500);` +
    ` await page.eval("fetch('/api/system?probe=queued').catch(() => {}); return true");` +
    ` await page.waitFor('return false', { timeout: 3000, label: 'what never comes' }); };`;
  const asserted = `export default async ({ page, check }) => { await page.goto('/', 300); await page.eval("console.error('logged before the assertion'); return true"); check(false, 'on purpose'); };`;
  const result = await run({ specs: { 'blank.spec.mjs': blank, 'asserted.spec.mjs': asserted }, env: { E2E_SHARDS: '1' } });
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /timed out waiting for: what never comes \(at http:\/\/127\.0\.0\.1:\d+\/\)\n {2}page: http:\/\/127\.0\.0\.1:\d+\/, readyState complete/);
  assert.match(result.output, /#root: <div id="root">/);
  assert.match(result.output, /console errors:\n {4}the page broke/);
  assert.match(result.output, /failed requests:\n(?: {4}.*\n)* {4}404 GET http:\/\/127\.0\.0\.1:\d+\/api\/no-such-route/);
  assert.match(result.output, /GET http:\/\/127\.0\.0\.1:\d+\/api\/events\?probe=0 \(EventSource, 200, /);
  // Any request the full pool kept waiting proves the point. The probe itself is not asked for by name:
  // on a loaded machine the app is still fetching chunks it prefetches when the streams open, those
  // wait in the same queue, and they fill the list's 20 lines (oldest first) ahead of the probe.
  assert.match(result.output, /still open:\n(?: {4}.*\n)* {4}GET http:\/\/127\.0\.0\.1:\d+\/\S+ \((?:Fetch|Script|Stylesheet|EventSource), not sent, /);
  assert.match(result.output, /^ {2}server: GET \/api\/health answered 200 in \d+ ms$/m);
  assert.match(result.output, /assertion failed: on purpose\n {2}console errors:\n {4}logged before the assertion/);
  assert.deepEqual(result.survivors, { chrome: [], server: false });
});

test('a navigation that never reached the app fails at the goto, and a read of storage off the app says where the tab is', { skip }, async () => {
  // An address Chrome refuses to open (a port past 65535) leaves the tab where the reset put it, on
  // about:blank, whose origin is opaque: the next read of storage threw a bare SecurityError
  const failed = `export default async ({ page }) => { await page.goto('9/', 0); };`;
  const blank = `export default async ({ page }) => { await page.reset(); await page.eval('return sessionStorage.length'); };`;
  const result = await run({ specs: { 'failed.spec.mjs': failed, 'blank.spec.mjs': blank }, env: { E2E_SHARDS: '1' } });
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /✗ failed\.spec\.mjs\n {2}the navigation to 9\/ did not reach the app \([^)]+\): the tab is on about:blank\n {2}page: about:blank/);
  assert.match(result.output, /✗ blank\.spec\.mjs\n {2}SecurityError: [^\n]*'sessionStorage'[^]*\(the tab is on about:blank/);
  assert.deepEqual(result.survivors, { chrome: [], server: false });
});

// ---------- shards ----------

/** Probe specs that say they ran; two want the fake CLI, and each shard runs its own after the rest */
const probe = (name, { fake = false, fail = false } = {}) =>
  `${fake ? 'export const fakeCli = true;\n' : ''}export default async () => { console.log('RAN ${name} ' + process.pid); ${fail ? `throw new Error('${name} failed on purpose');` : ''} };`;
const probes = {
  'a.spec.mjs': probe('a.spec.mjs'),
  'b.spec.mjs': probe('b.spec.mjs'),
  'c.spec.mjs': probe('c.spec.mjs'),
  'x-fake.spec.mjs': probe('x-fake.spec.mjs', { fake: true }),
  'y-fake.spec.mjs': probe('y-fake.spec.mjs', { fake: true }),
};
const ran = (output) => [...output.matchAll(/^RAN (\S+) (\d+)$/gm)].map(([, name, pid]) => ({ name, pid }));

test('E2E_SHARD=k/N: the shards together run every spec once, fakeCli ones last in theirs, the same k/N the same specs', { skip }, async () => {
  const count = 3;
  const seen = [];
  for (let k = 1; k <= count; k++) {
    const r = await run({ specs: probes, env: { E2E_SHARD: `${k}/${count}` } });
    assert.equal(r.code, 0, r.output);
    assert.deepEqual(r.survivors, { chrome: [], server: false });
    assert.deepEqual(r.sandboxLeft, []);
    seen.push(ran(r.output).map((x) => x.name));
  }
  const all = seen.flat();
  assert.deepEqual([...all].sort(), Object.keys(probes).sort(), `every spec exactly once: ${JSON.stringify(seen)}`);
  for (const names of seen) {
    const firstFake = names.findIndex((n) => n.includes('fake'));
    if (firstFake >= 0) assert.ok(names.slice(firstFake).every((n) => n.includes('fake')), `a shard runs its fakeCli specs last: ${JSON.stringify(names)}`);
  }
  const again = await run({ specs: probes, env: { E2E_SHARD: `2/${count}` } });
  assert.deepEqual(ran(again.output).map((x) => x.name), seen[1], 'the same shard runs the same specs again');
  assert.deepEqual(again.survivors, { chrome: [], server: false });
});

test('an invalid E2E_SHARD or E2E_SHARDS stops before starting anything', { skip }, async () => {
  for (const env of [{ E2E_SHARD: '4/3' }, { E2E_SHARD: 'x' }, { E2E_SHARDS: '0' }, { E2E_SHARDS: 'two' }]) {
    const r = await run({ specs: probes, env });
    assert.equal(r.code, 2, `${JSON.stringify(env)}\n${r.output}`);
    assert.doesNotMatch(r.output, /^RAN /m);
  }
});

test('E2E_SHARDS=N runs the shards side by side and reports them in the order of one run', { skip }, async () => {
  const specs = { ...probes, 'b.spec.mjs': probe('b.spec.mjs', { fail: true }) };
  const r = await run({ specs, env: { E2E_SHARDS: '3' } });
  assert.equal(r.code, 1, r.output);
  const runs = ran(r.output);
  assert.deepEqual(runs.map((x) => x.name).sort(), Object.keys(specs).sort());
  assert.equal(new Set(runs.map((x) => x.pid)).size, 3, 'three runner processes');
  // The report is in a single run's order: the ordinary specs by name, then the fakeCli ones
  const order = [...r.output.matchAll(/^[✓✗] (\S+\.spec\.mjs)/gm)].map(([, f]) => f);
  assert.deepEqual(order.slice(0, 5), ['a.spec.mjs', 'b.spec.mjs', 'c.spec.mjs', 'x-fake.spec.mjs', 'y-fake.spec.mjs']);
  assert.match(r.output, /✗ b\.spec\.mjs\n  b\.spec\.mjs failed on purpose/);
  assert.match(r.output, /failed:\n✗ b\.spec\.mjs\n1 spec\(s\) failed\s*$/);
  assert.match(r.output, /^shard 3\/3: /m);
  assert.deepEqual(r.survivors, { chrome: [], server: false });
  assert.deepEqual(r.sandboxLeft, []);
});

test('E2E_SHARDS=1 and a single spec run in this process, with no children', { skip }, async () => {
  for (const [env, specs] of [[{ E2E_SHARDS: '1' }, probes], [{ E2E_SHARDS: '4' }, { 'a.spec.mjs': probes['a.spec.mjs'] }]]) {
    const r = await run({ specs, env });
    assert.equal(r.code, 0, r.output);
    assert.doesNotMatch(r.output, /shards in parallel/);
    assert.equal(new Set(ran(r.output).map((x) => x.pid)).size, 1);
  }
});

test('SIGTERM to a sharded run closes every shard’s browser and server', { skip }, async () => {
  const r = await run({ specs: { 'a.spec.mjs': probes['a.spec.mjs'], 'hang.spec.mjs': hang }, env: { E2E_SHARDS: '2', E2E_SPEC_TIMEOUT: '600000' }, beforeEnd: ({ child }) => child.kill('SIGTERM') });
  assert.equal(r.code, 143, r.output);
  assert.ok(r.during.length > 0);
  assert.deepEqual(r.survivors, { chrome: [], server: false });
  assert.deepEqual(r.sandboxLeft, []);
});

test('the run limit of a sharded run closes every shard’s browser and server', { skip }, async () => {
  // A spec that hangs in each shard, both within their own limit: only E2E_TIMEOUT in the parent ends them
  const r = await run({ specs: { 'hang-a.spec.mjs': hang, 'hang-b.spec.mjs': hang }, env: { E2E_SHARDS: '2', E2E_SPEC_TIMEOUT: '600000', E2E_TIMEOUT: '30000' }, beforeEnd: () => {} });
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /the e2e run exceeded 30s/);
  assert.ok(r.during.length > 0);
  assert.deepEqual(r.survivors, { chrome: [], server: false });
  assert.deepEqual(r.sandboxLeft, []);
});

test('outside CI the runner refuses to start unless inside a Sluice job or with E2E_ALLOW_LOCAL=1, and starts nothing', { skip }, async () => {
  const spec = probes['a.spec.mjs'];
  // This test itself runs inside Sluice's `test` gate, whose SLUICE_JOB the refused runs must not see
  for (const env of [
    { CI: '', SLUICE_JOB: '', E2E_ALLOW_LOCAL: '' },
    { CI: 'false', SLUICE_JOB: '', E2E_ALLOW_LOCAL: '0' },
  ]) {
    const r = await run({ specs: { 'a.spec.mjs': spec }, env });
    assert.equal(r.code, 2, r.output);
    assert.match(r.output, /runs through Sluice/);
    assert.match(r.output, /gates \["e2e"\]/);
    assert.doesNotMatch(r.output, /e2e:remote/);
    assert.deepEqual(ran(r.output), []);
    assert.deepEqual(r.survivors, { chrome: [], server: false });
  }
  const allowed = await run({ specs: { 'a.spec.mjs': spec }, env: { CI: '', SLUICE_JOB: '', E2E_ALLOW_LOCAL: '1' } });
  assert.equal(allowed.code, 0, allowed.output);
  const queued = await run({ specs: { 'a.spec.mjs': spec }, env: { CI: '', SLUICE_JOB: 'job-1', E2E_ALLOW_LOCAL: '' } });
  assert.equal(queued.code, 0, queued.output);
});

test('a CI shard split in two parts: a hang fails by name at its recorded time’s limit, one that keeps its own at the run’s derived limit', { skip }, async () => {
  // CI's shape: E2E_SHARD=k/N with E2E_SHARDS=2. Each part gets one spec. a-hang has a recorded second,
  // so it is held to the floor (3 s here) whatever it declares; b-hang keeps its declared 600 s, so only
  // the part's run limit, 1 × its 1 s predicted + 45 s, can end it. The margin leaves the API and
  // Chrome room to boot on a loaded machine, as in the run-limit test above
  const fixed = `export const fixedTimeout = true;\n${hang}`;
  let merged = null;
  let parts = [];
  const r = await run({
    specs: { 'a-hang.spec.mjs': hang, 'b-hang.spec.mjs': fixed },
    timings: { 'a-hang.spec.mjs': 1, 'b-hang.spec.mjs': 1 },
    env: { E2E_SHARD: '1/1', E2E_SHARDS: '2', E2E_SPEC_TIMEOUT: '600000', E2E_SPEC_TIMEOUT_MIN: '3000', E2E_TIMEOUT_FACTOR: '1', E2E_TIMEOUT_MARGIN: '45000', E2E_TIMINGS: 'DIR/out/timings-1.json' },
    beforeEnd: () => {},
    after: (dir) => {
      const out = join(dir, 'out');
      if (existsSync(out)) parts = readdirSync(out);
      if (existsSync(join(out, 'timings-1.json'))) merged = JSON.parse(readFileSync(join(out, 'timings-1.json'), 'utf8'));
    },
  });
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /- 2 parts in parallel/);
  assert.match(r.output, /✗ a-hang\.spec\.mjs\n  a-hang\.spec\.mjs took longer than 3s\n  its limit: 3 × its 1 s in e2e\/timings\.json/);
  assert.match(r.output, /\[part \d\] the e2e run exceeded 46s \(1 × 1 s predicted \+ 45 s \(E2E_TIMEOUT_FACTOR, E2E_TIMEOUT_MARGIN\)\) in spec b-hang\.spec\.mjs/);
  // The runner's own limit ended it, not the watchdog's 30 s later nor the parent's after that
  assert.doesNotMatch(r.output, /watchdog: /);
  assert.ok(r.seconds < 46 + 25, `the run ended ${r.seconds.toFixed(1)} s after it started`);
  assert.deepEqual(parts, ['timings-1.json'], 'one timings file for the shard, its parts folded in');
  assert.deepEqual(merged, {}, 'neither spec passed, so neither has a time');
  assert.deepEqual(r.survivors, { chrome: [], server: false });
  assert.deepEqual(r.sandboxLeft, []);
});
