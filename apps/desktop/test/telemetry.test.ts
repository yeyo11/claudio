import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { CANARIES, leaked } from '../../../packages/telemetry/test/canaries.ts';
import { DesktopServerError, DesktopTelemetry, OUTPUT_LINES, processGone, serverEnded, SPOOL_DIR, SPOOL_MAX, stderrOf, storedLevel } from '../src/telemetry.ts';

// The shell's and the daemon's error reports: written to a spool, handed to a fake server.

const roots: string[] = [];
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-desktop-telemetry-'));
  roots.push(dir);
  return dir;
}

/** The environment is handed in, so the CI these run in does not turn telemetry off */
function reports(dir: string, env: Record<string, string> = {}): DesktopTelemetry {
  return new DesktopTelemetry({ dataDir: dir, version: '0.24.0', component: 'desktop-daemon', roots: [fileURLToPath(new URL('../src', import.meta.url))], env: () => env, log: () => undefined });
}

const spooled = (dir: string): string[] => {
  try {
    return readdirSync(join(dir, SPOOL_DIR)).sort();
  } catch {
    return [];
  }
};

interface Spooled {
  tags: Record<string, string>;
  release: string;
  level: string;
  exception: { values: { type: string; code?: string; value?: string }[] };
  breadcrumbs?: { message: string }[];
  user?: unknown;
}

const read = (dir: string, name: string): Spooled => JSON.parse(readFileSync(join(dir, SPOOL_DIR, name), 'utf8')) as Spooled;

interface FakeApi {
  origin: string;
  envelopes: { header: { dsn?: string }; event: Spooled; authorization: string | undefined }[];
  state: { level: string; dsn: string | null };
  answer: number;
}

async function fakeApi(): Promise<FakeApi> {
  const api: FakeApi = { origin: '', envelopes: [], state: { level: 'errors', dsn: 'https://key@sentry.invalid/1' }, answer: 200 };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/api/telemetry') return void res.end(JSON.stringify(api.state));
      const [header = '', , event = ''] = Buffer.concat(chunks).toString().split('\n');
      api.envelopes.push({ header: JSON.parse(header) as { dsn?: string }, event: JSON.parse(event) as Spooled, authorization: req.headers.authorization });
      res.statusCode = api.answer;
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  api.origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return api;
}

const headers = { authorization: 'Bearer desktop' };

test("a server's death is spooled with its code and the end of its stderr, without what gives the machine away", async () => {
  const dir = tmp();
  const detail = `The server exited with code 1.\n\n${Array.from({ length: 30 }, (_, i) => `line ${String(i)}`).join('\n')}\nError: ENOENT: open '/home/zoraida/clientes/quillberg/x' sk-ant-api03-Zq8Xw2Lm9Tk4 zoraida.vexley@quillberg.example 192.168.47.203`;
  await reports(dir).report(serverEnded({ code: 1, ready: true, crashes: 3 }), { area: 'launcher', level: 'fatal', output: stderrOf(detail) });
  const [name] = spooled(dir);
  assert.ok(name);
  const event = read(dir, name);
  assert.equal(event.release, 'claudio@0.24.0');
  assert.deepEqual([event.tags.component, event.tags.distribution, event.tags.area, event.level], ['desktop-daemon', 'desktop', 'launcher', 'fatal']);
  assert.equal(event.exception.values.at(-1)?.type, 'DesktopServerError');
  assert.equal(event.exception.values.at(-1)?.code, 'desktop.server-exit');
  assert.equal(event.exception.values.at(-1)?.value, 'the server stopped unexpectedly 3 times in ten minutes, last with code 1');
  assert.equal(event.breadcrumbs?.length, OUTPUT_LINES);
  assert.equal(event.user, undefined, 'the server stamps the installation, not the spool');
  const written = JSON.stringify(event);
  for (const canary of CANARIES.filter((one) => ['home path', 'email', 'Anthropic token', 'IPv4'].includes(one.kind))) assert.deepEqual(leaked(written, canary), [], canary.kind);
});

test('a process that ended as it should is no report, and one that did not carries its reason as a code', () => {
  assert.equal(processGone('renderer', 'clean-exit', 0), null);
  assert.equal(processGone('GPU', 'crashed', 139)?.code, 'desktop.crashed');
  assert.equal(processGone('renderer', 'oom', 9)?.message, 'the window renderer of the desktop app went away with exit code 9');
});

test('a "no" from the settings file, the environment, DO_NOT_TRACK or CI spools nothing', async () => {
  const off = tmp();
  writeFileSync(join(off, 'app-settings.json'), JSON.stringify({ telemetry: 'off' }));
  const broken = tmp();
  writeFileSync(join(broken, 'app-settings.json'), '{not json');
  assert.deepEqual([storedLevel(off), storedLevel(broken), storedLevel(tmp())], ['off', 'off', undefined]);
  const error = new DesktopServerError('desktop.daemon-silent', 'the process that supervises the server did not answer');
  for (const [dir, env] of [[off, {}], [broken, {}], [tmp(), { CLAUDIO_TELEMETRY: 'off' }], [tmp(), { DO_NOT_TRACK: '1' }], [tmp(), { CI: 'true' }]] as const) {
    await reports(dir, env).report(error);
    assert.deepEqual(spooled(dir), []);
  }
});

test('the spool keeps the newest reports and forgets old ones', async () => {
  const dir = tmp();
  mkdirSync(join(dir, SPOOL_DIR));
  for (let i = 0; i < SPOOL_MAX; i += 1) writeFileSync(join(dir, SPOOL_DIR, `1000000000${String(100 + i)}-old.json`), '{}');
  const stale = join(dir, SPOOL_DIR, '1000000000100-old.json');
  utimesSync(stale, new Date(0), new Date(0));
  await reports(dir).report(serverEnded({ code: 1, ready: false, crashes: 1 }));
  const names = spooled(dir);
  assert.equal(names.length, SPOOL_MAX);
  assert.ok(!names.includes('1000000000100-old.json'));
});

test('a flush posts each report with the DSN the server names and the desktop credential, then removes it', async () => {
  const dir = tmp();
  const api = await fakeApi();
  const telemetry = reports(dir);
  await telemetry.flush({ origin: api.origin, headers });
  assert.equal(api.envelopes.length, 0);
  await telemetry.report(serverEnded({ code: 1, ready: false, crashes: 1 }));
  await telemetry.flush({ origin: api.origin, headers });
  assert.deepEqual(api.envelopes.map((one) => [one.header.dsn, one.authorization, one.event.exception.values.at(-1)?.code]), [['https://key@sentry.invalid/1', 'Bearer desktop', 'desktop.server-start']]);
  assert.deepEqual(spooled(dir), []);
});

test('what the server cannot take now waits, what it will never take or may not send is dropped', async () => {
  const dir = tmp();
  const api = await fakeApi();
  const telemetry = reports(dir);
  const report = () => telemetry.report(serverEnded({ code: 1, ready: false, crashes: 1 }));
  await report();
  await telemetry.flush({ origin: 'http://127.0.0.1:1', headers });
  assert.equal(spooled(dir).length, 1, 'no server');
  api.answer = 429;
  await telemetry.flush({ origin: api.origin, headers });
  assert.equal(spooled(dir).length, 1, 'rate limited');
  api.answer = 400;
  await telemetry.flush({ origin: api.origin, headers });
  assert.deepEqual(spooled(dir), [], 'refused for good');
  await report();
  api.state = { level: 'off', dsn: null };
  api.envelopes.length = 0;
  await telemetry.flush({ origin: api.origin, headers });
  assert.deepEqual(spooled(dir), []);
  assert.equal(api.envelopes.length, 0);
});

test('a claim left by a process that died while sending is taken up again', async () => {
  const dir = tmp();
  const api = await fakeApi();
  const telemetry = reports(dir);
  await telemetry.report(serverEnded({ code: 1, ready: false, crashes: 1 }));
  const [name = ''] = spooled(dir);
  const claimed = join(dir, SPOOL_DIR, `${name}.sending`);
  renameSync(join(dir, SPOOL_DIR, name), claimed);
  await telemetry.flush({ origin: api.origin, headers });
  assert.equal(api.envelopes.length, 0, 'another process holds it');
  const tenMinutesAgo = new Date(Date.now() - 600_000);
  utimesSync(claimed, tenMinutesAgo, tenMinutesAgo);
  await telemetry.flush({ origin: api.origin, headers });
  assert.equal(api.envelopes.length, 1);
  assert.deepEqual(spooled(dir), []);
});

test('the SDK loads from a CommonJS bundle built as the desktop builds main and daemon', async () => {
  const out = tmp();
  const data = tmp();
  await build({ entryPoints: [fileURLToPath(new URL('../src/telemetry.ts', import.meta.url))], outfile: join(out, 'telemetry.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node24', logLevel: 'silent' });
  const script = `
    const { DesktopTelemetry, serverEnded } = require(process.argv[1]);
    new DesktopTelemetry({ dataDir: process.argv[2], version: '0.24.0', component: 'desktop-shell', roots: [], env: () => ({}), log: (line) => { throw new Error(line); } })
      .report(serverEnded({ code: 1, ready: false, crashes: 1 }));
  `;
  // A process of its own, outside the repository, so nothing resolves from node_modules
  execFileSync(process.execPath, ['-e', script, join(out, 'telemetry.cjs'), data], { cwd: out });
  assert.equal(spooled(data).length, 1);
});
