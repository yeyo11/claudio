import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { TelemetryLedgerEntry } from '@claudio/shared';
import { collectSourceFacts } from '@claudio/telemetry/bundle-plugin';
import { readInstallIdentity } from '@claudio/telemetry/install-id';
import { writeEnvelope } from '@claudio/telemetry/sentry';
import { CANARIES, leaked } from '../../telemetry/test/canaries.ts';
import { AppSettingsStore } from '../src/app-settings.ts';
import { Db } from '../src/db.ts';
import { recordServerExit, SERVER_EXIT_FILE, takeServerExit } from '../src/launcher/protocol.ts';
import { loadConfig, type CoreConfig } from '../src/paths.ts';
import { meshDeathError, ProcessExitError, telemetryIdentity, TelemetryReports } from '../src/telemetry-reports.ts';
import { TelemetryService } from '../src/telemetry-service.ts';
import { reportStartFailure, START_FAILURE_FILE } from '../src/telemetry-start.ts';
import { TelemetryStore } from '../src/telemetry-store.ts';
import { fakeIngest } from './fake-ingest.ts';
import { tempConfig } from './helpers.ts';

/*
 * The server's reports from the failure to the wire: a fake ingest on loopback receives them, and
 * the canaries of @claudio/telemetry are planted wherever text gets in.
 */

const facts = await collectSourceFacts();

interface Event {
  release?: string;
  level?: string;
  user?: { id: string };
  tags: Record<string, unknown>;
  exception: { values: { type: string; code?: string; value?: string; stacktrace?: { frames: { filename: string }[] } }[] };
  breadcrumbs?: { message: string; timestamp?: number }[];
}

async function setup(t: test.TestContext, { env = {}, config = tempConfig() }: { env?: Record<string, string>; config?: CoreConfig } = {}) {
  const ingest = await fakeIngest();
  const appSettings = new AppSettingsStore(loadConfig({ CLAUDIO_DATA_DIR: config.dataDir, CLAUDE_CONFIG_DIR: join(config.dataDir, 'claude'), ...env }));
  const db = new Db(config);
  const telemetry = new TelemetryService({ dataDir: config.dataDir, version: '1.2.3', appSettings, store: new TelemetryStore(db.connection), env, build: { dsn: ingest.dsn, environment: 'production' } });
  const printed: string[] = [];
  const reports = new TelemetryReports({
    telemetry,
    dataDir: config.dataDir,
    identity: { release: telemetry.release, environment: telemetry.environment, component: 'server', distribution: 'docker' },
    env,
    facts,
    sampleRate: 1,
    log: (line) => printed.push(line),
  });
  t.after(async () => {
    await reports.stop();
    db.close();
    await ingest.close();
  });
  /** Everything reported so far is on the wire */
  const sent = async (): Promise<Event[]> => {
    await reports.settled();
    await reports.flush();
    return ingest.received.map((one) => one.payload as unknown as Event);
  };
  const ledger = (): TelemetryLedgerEntry[] => telemetry.sent();
  const post = (event: object, dsn = ingest.dsn): Promise<void> => reports.receive(Buffer.from(writeEnvelope('error', event, { dsn })));
  return { ingest, telemetry, reports, printed, sent, ledger, post, dataDir: config.dataDir };
}

test('an error arrives at Sentry rebuilt, with the installation id and this build, and the ledger shows what was sent', async (t) => {
  const { reports, sent, ledger, ingest, dataDir } = await setup(t);
  assert.equal(readInstallIdentity(dataDir), undefined);
  reports.start();
  reports.error(new Error('database is locked'), { area: 'server', route: 'GET /api/chats/:id', status: 500 });
  const [event] = await sent();
  assert.equal(event?.release, 'claudio@1.2.3');
  assert.equal(event.user?.id, readInstallIdentity(dataDir)?.installId);
  assert.deepEqual(event.tags, { component: 'server', distribution: 'docker', area: 'server', route: 'GET /api/chats/:id', status: 500 });
  assert.equal(event.exception.values[0]?.value, 'database is locked');
  assert.deepEqual(ledger().map((entry) => [entry.kind, entry.state, entry.event]), [['error', 'sent', ingest.received[0]?.payload]]);
});

test('nothing private planted in an error, a log line, a child\'s output or a page\'s envelope reaches the wire or the disk', async (t) => {
  const { reports, sent, ledger, ingest, post } = await setup(t);
  reports.start();
  for (const canary of CANARIES) {
    reports.log('error', `chat failed: ${canary.text}`);
    reports.error(new Error(`${canary.kind} ${canary.text}`, { cause: new Error(canary.text) }), { area: 'chats', output: [canary.text] });
    await post({ message: canary.text, server_name: canary.text, request: { url: canary.text }, extra: { a: canary.text }, user: { ip_address: canary.text }, tags: { component: 'web', route: canary.text }, exception: { values: [{ type: canary.text, value: canary.text }] } });
  }
  await sent();
  assert.ok(ingest.received.length > 0);
  const outside = JSON.stringify([ingest.received.map(({ url, body }) => [url, body]), ledger()]);
  for (const canary of CANARIES) assert.deepEqual(leaked(outside, canary), [], canary.kind);
});

test('one failure repeated is one report', async (t) => {
  const { reports, sent } = await setup(t);
  reports.start();
  for (let n = 0; n < 5; n += 1) {
    reports.error(new Error('database is locked'));
    await reports.settled();
  }
  assert.equal((await sent()).length, 1);
});

test('a page\'s report keeps its own release and component, and gets the rest of the identity from the server', async (t) => {
  const { post, sent, dataDir } = await setup(t);
  await post({ release: 'claudio@1.2.2', tags: { component: 'web', distribution: 'desktop' }, user: { id: 'someone else' }, exception: { values: [{ type: 'TypeError', value: 'database is locked' }] } });
  const [event] = await sent();
  assert.deepEqual([event?.release, event?.tags, event?.user?.id], ['claudio@1.2.2', { component: 'web', distribution: 'docker' }, readInstallIdentity(dataDir)?.installId]);
});

test('an envelope for another project, or none at all, is refused; one with nothing to send is taken and forgotten', async (t) => {
  const { reports, post, ledger, ingest } = await setup(t);
  const event = { exception: { values: [{ type: 'Error', value: 'database is locked' }] } };
  await assert.rejects(post(event, 'http://other@127.0.0.1:9/7'), { statusCode: 403, code: 'telemetry.wrong-dsn' });
  await assert.rejects(reports.receive('{}\n'), { statusCode: 403 });
  for (const body of ['', 'zoraida', '{"dsn"']) await assert.rejects(reports.receive(body), (error: Error & { statusCode?: number }) => error.statusCode === 400 && !error.message.includes('zoraida'));
  await reports.receive(`{"dsn":"${ingest.dsn}"}\n{"type":"attachment","length":7,"filename":"zoraida.jsonl"}\nzoraida\n`);
  assert.deepEqual(ledger(), []);
});

test('with reports off nothing is built, kept, queued or sent, and no installation id is made', async (t) => {
  for (const env of [{ CLAUDIO_TELEMETRY: 'off' }, { DO_NOT_TRACK: '1' }, { CI: 'true' }] as Record<string, string>[]) {
    const { reports, post, sent, ledger, ingest, dataDir } = await setup(t, { env });
    reports.start();
    reports.error(new Error('database is locked'));
    reports.timing({ route: 'GET /api/chats/:id', status: 200, startedAt: Date.now(), durationMs: 3 });
    await post({ exception: { values: [{ type: 'Error' }] } });
    await sent();
    assert.deepEqual([reports.enabled, reports.sampled(), ledger(), ingest.begun, readInstallIdentity(dataDir)], [false, false, [], 0, undefined], JSON.stringify(env));
  }
});

test('turning reports off mid-way drops what waited; turning them on again sends only what comes after', async (t) => {
  const { reports, telemetry, sent, ledger, ingest } = await setup(t);
  reports.start();
  reports.log('warning', 'slow request');
  reports.error(new Error('database is locked'));
  await reports.settled();
  await telemetry.update({ level: 'off' });
  reports.consentChanged();
  await sent();
  assert.deepEqual([ingest.begun, ledger().map((entry) => entry.state)], [0, ['dropped']]);
  await telemetry.update({ level: 'errors' });
  reports.consentChanged();
  reports.error(new TypeError('the disk is full'));
  const events = await sent();
  assert.equal(events.length, 1);
  assert.equal(events[0]?.breadcrumbs, undefined);
});

test('a settings file that cannot be read sends nothing: it may hold a "no"', async (t) => {
  const config = tempConfig();
  mkdirSync(config.dataDir, { recursive: true });
  writeFileSync(join(config.dataDir, 'app-settings.json'), '{"telemetry":"off"');
  const { reports, sent, ingest } = await setup(t, { config });
  reports.start();
  reports.error(new Error('database is locked'));
  await sent();
  assert.deepEqual([reports.enabled, ingest.begun], [false, 0]);
});

test('CLAUDIO_TELEMETRY_DEBUG prints the events that would leave, and none does', async (t) => {
  const { reports, sent, printed, ingest, ledger } = await setup(t, { env: { CLAUDIO_TELEMETRY_DEBUG: '1' } });
  reports.start();
  reports.error(new Error('open /home/zoraida/quillberg'));
  await sent();
  assert.equal(printed.length, 1);
  assert.match(printed[0]!, /^telemetry \(debug, not sent\): \{"event_id"/);
  assert.equal(/zoraida|quillberg/.test(printed[0]!), false);
  assert.deepEqual([ingest.begun, ledger()], [0, []]);
});

test('usage counts of finished days are sent only to who asked for them, without the installation id', async (t) => {
  const { telemetry, sent, ingest, dataDir, reports } = await setup(t);
  const yesterday = new Date(Date.now() - 86_400_000);
  telemetry.store.countUsage('screen.home', yesterday);
  reports.error(new Error('database is locked'));
  await sent();
  assert.equal(ingest.received.some(({ body }) => body.includes('screen.home')), false, 'with errors only, counts stay');
  await telemetry.update({ level: 'all' });
  telemetry.store.countUsage('screen.home', yesterday);
  telemetry.store.countUsage('screen.chats');
  await sent();
  const usage = ingest.received.filter(({ body }) => body.includes('trace_metric'));
  assert.equal(usage.length, 1);
  assert.equal(usage[0]?.body.includes('screen.chats'), false, 'today is not over');
  assert.equal(usage[0]?.body.includes(readInstallIdentity(dataDir)!.installId), false);
});

test('a server that crashed under the launcher is reported by the next one, as the version it was', async (t) => {
  const { reports, sent, dataDir } = await setup(t);
  recordServerExit(dataDir, { version: '1.2.2', code: 134, at: new Date().toISOString() });
  reports.start();
  const [event] = await sent();
  assert.deepEqual([event?.release, event?.level, event?.exception.values[0]?.code, event?.tags.area], ['claudio@1.2.2', 'fatal', 'launcher.server-exit', 'launcher']);
  assert.equal(takeServerExit(dataDir), null, 'once');
});

test('a server that wrote to stderr and exited 1 under the launcher is reported by the next one with its reason, when it died and its last lines', async (t) => {
  const { reports, sent, dataDir } = await setup(t);
  const appDir = mkdtempSync(join(tmpdir(), 'claudio-launcher-app-'));
  t.after(() => rmSync(appDir, { recursive: true, force: true }));
  // The server leaves its reason in the file the launcher then completes, writes what docker logs
  // shows, and ends the way index.ts ends on a taken port
  const api = `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
mkdirSync(join(process.env.CLAUDIO_DATA_DIR, 'app'), { recursive: true });
writeFileSync(join(process.env.CLAUDIO_DATA_DIR, 'app', ${JSON.stringify(SERVER_EXIT_FILE)}), JSON.stringify({ pid: process.pid, reason: 'port-taken' }));
process.stderr.write('${CANARIES.map((canary) => canary.text.replaceAll("'", '')).join(' ')}\\n');
process.stderr.write("port 8797 on 0.0.0.0 is taken. Stop what holds it (ss -ltnp 'sport = :8797'), or run with PORT=<free port> and, for the web dev server, VITE_API_TARGET=http://127.0.0.1:<that port>.\\n");
process.exit(1);
`;
  writeFileSync(join(appDir, 'api.mjs'), api);
  writeFileSync(join(appDir, 'guard.mjs'), '');
  writeFileSync(join(appDir, 'image.json'), JSON.stringify({ version: '1.2.2', imageInputs: 'x', nodeAbi: process.versions.modules }));
  const launcher = spawn(process.execPath, [...process.execArgv, fileURLToPath(new URL('./fixtures/launcher-harness.ts', import.meta.url)), appDir, dataDir], {
    env: { ...process.env, CLAUDIO_DATA_DIR: dataDir, PORT: '1', TRIAL_MS: '3000' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let logs = '';
  launcher.stderr.on('data', (chunk: Buffer) => (logs += chunk.toString()));
  const before = Date.now();
  assert.equal(await new Promise((resolve) => launcher.once('exit', resolve)), 1);
  assert.match(logs, /port 8797 on 0\.0\.0\.0 is taken/, 'docker logs still shows what the server wrote');

  reports.start();
  const [event] = await sent();
  const caught = event?.exception.values.at(-1);
  assert.deepEqual([event?.release, event?.level, caught?.code, event?.tags.area], ['claudio@1.2.2', 'fatal', 'launcher.server-exit', 'launcher']);
  assert.equal(caught?.value, 'the server exited with code 1 under the launcher: its port was taken');
  assert.deepEqual(caught?.stacktrace?.frames.map((frame) => frame.filename), ['app:///packages/core/src/launcher/main.ts'], 'not the stack of the server that reports it');
  const lines = event?.breadcrumbs ?? [];
  assert.match(lines.at(-2)?.message ?? '', /^port <n> on <ip> is taken\. Stop what holds it/);
  assert.match(lines.at(-1)?.message ?? '', /^the server exited with code 1 after \d+ seconds$/);
  // When it died, not when the next one reported it
  const at = lines.at(-1)?.timestamp ?? 0;
  assert.ok(at * 1000 >= before - 1000 && at * 1000 <= Date.now(), String(at));
  assert.equal(lines.every((line) => line.timestamp === at), true);
  for (const canary of CANARIES) assert.deepEqual(leaked(JSON.stringify(event), canary), [], canary.kind);
});

test('an exit somebody asked for leaves no word, and a planted file says nothing', (t) => {
  void t;
  const { dataDir } = tempConfig();
  for (const code of [0, 75]) recordServerExit(dataDir, { version: '1.2.2', code, at: '' });
  assert.equal(takeServerExit(dataDir), null);
  mkdirSync(join(dataDir, 'app'), { recursive: true });
  for (const planted of ['zoraida', '{"version":"/home/zoraida","code":1}', '{"version":"1.2.2","code":"zoraida"}', '{"version":"1.2.2","code":70000}', 'null']) {
    writeFileSync(join(dataDir, 'app', SERVER_EXIT_FILE), planted);
    assert.equal(takeServerExit(dataDir), null, planted);
  }
});

test('a rollback and a dead child are reported with a code of their own', async (t) => {
  const { reports, sent } = await setup(t);
  reports.start();
  reports.rollback('1.3.0');
  reports.error(new ProcessExitError('terminal.host-exit', 'the terminal host exited (SIGSEGV)'), { area: 'terminal', output: ['at /home/zoraida/quillberg.js'] });
  const events = await sent();
  assert.deepEqual(events.map((event) => [event.release, event.exception.values[0]?.code]).sort(), [['claudio@1.2.3', 'terminal.host-exit'], ['claudio@1.3.0', 'launcher.rollback']]);
  assert.equal(/zoraida|quillberg/.test(JSON.stringify(events)), false);
});

test("a mesh daemon's panic is reported with its place in the crate, and its message only as far as it is known", async (t) => {
  const { reports, sent, ingest } = await setup(t);
  reports.start();
  const died = (file: string, message: string): void => {
    const death = { code: null, signal: 'SIGABRT', unresponsive: false, output: [`claudio-mesh panic at ${file}:12: ${message}`], panic: { file, line: 12, message } };
    reports.error(meshDeathError(death), { area: 'mesh', output: death.output });
  };
  died('claudio-mesh/src/daemon.rs', 'called `Option::unwrap()` on a `None` value');
  died('iroh-1.7.0/src/endpoint.rs', `zoraida's quillberg /home/zoraida/quillberg`);
  died('<external>', 'attempt to subtract with overflow');
  const events = await sent();
  const caught = events.map((event) => event.exception.values[0] as { code?: string; value?: string; stacktrace?: { frames: { filename: string; lineno?: number }[] } });
  assert.deepEqual(caught.map((value) => value.code), ['mesh.daemon-panic', 'mesh.daemon-panic', 'mesh.daemon-panic']);
  assert.equal(caught[0]?.value, 'the mesh daemon panicked: called `Option::unwrap()` on a `None` value');
  assert.deepEqual(caught.map((value) => value.stacktrace?.frames.map(({ filename, lineno }) => `${filename}:${String(lineno)}`)), [
    ['app:///crates/claudio-mesh/src/daemon.rs:12'],
    ['app:///crates/iroh-1.7.0/src/endpoint.rs:12'],
    ['<external>:undefined'],
  ]);
  assert.equal(/zoraida|quillberg/.test(JSON.stringify(ingest.received.map(({ body }) => body))), false);
});

test('a server that cannot start says so once an hour, and the next that starts has it in its ledger', async (t) => {
  const ingest = await fakeIngest();
  t.after(() => ingest.close());
  const { dataDir } = tempConfig();
  const env = { CLAUDIO_DATA_DIR: dataDir, CLAUDE_CONFIG_DIR: join(dataDir, 'claude'), CLAUDIO_TELEMETRY_DSN: ingest.dsn };
  const fail = (extra: Record<string, string> = {}): Promise<void> => reportStartFailure(new Error('cannot open /home/zoraida/quillberg.db'), { env: { ...env, ...extra }, identity: () => ({ component: 'server', release: 'claudio@1.2.3' }) });
  await fail({ CLAUDIO_TELEMETRY: 'off' });
  assert.deepEqual([ingest.begun, existsSync(join(dataDir, START_FAILURE_FILE))], [0, false]);
  await fail();
  await fail();
  assert.equal(ingest.received.length, 1, 'whatever keeps restarting it');
  assert.equal(/zoraida|quillberg/.test(ingest.received[0]!.body + readFileSync(join(dataDir, START_FAILURE_FILE), 'utf8')), false);

  const next = await setup(t, { config: { ...tempConfig(), dataDir } });
  next.reports.start();
  await next.sent();
  assert.deepEqual([next.ledger().map((entry) => entry.state), next.ingest.begun], [['sent'], 0], 'known, and not sent twice');
  assert.equal(existsSync(join(dataDir, START_FAILURE_FILE)), false);
});

test('a start failure that did not get out is sent by the next server, rebuilt from what the file says', async (t) => {
  const { reports, sent, dataDir } = await setup(t);
  writeFileSync(join(dataDir, START_FAILURE_FILE), JSON.stringify({ at: new Date().toISOString(), sent: false, event: { message: 'zoraida', tags: { area: 'server' }, exception: { values: [{ type: 'Error', value: 'quillberg' }] } } }));
  reports.start();
  const events = await sent();
  assert.equal(events.length, 1);
  assert.equal(/zoraida|quillberg/.test(JSON.stringify(events)), false);
});

test('what is reported on the way out waits in the database for the next server', async (t) => {
  const { reports, ledger, ingest } = await setup(t);
  reports.start();
  reports.error(new Error('database is locked'));
  await reports.stop();
  assert.deepEqual([ledger().map((entry) => entry.state), ingest.begun], [['queued'], 0]);
  reports.error(new Error('the disk is full'));
  await reports.settled();
  assert.equal(ledger().length, 1, 'nothing after it stopped');
});

test('a process says which Claudio it is part of, and an unknown one is a run from source', () => {
  assert.deepEqual(telemetryIdentity({ profile: 'full' }, '1.2.3', { CLAUDIO_LAUNCHER: 'desktop', CLAUDIO_SHELL_VERSION: '1.0.0' }), { component: 'server', distribution: 'desktop', shell: '1.0.0', payload: '1.2.3' });
  assert.deepEqual(telemetryIdentity({ profile: 'headless', distribution: 'docker' }, '1.2.3', {}), { component: 'server', distribution: 'docker-headless' });
  assert.deepEqual(telemetryIdentity({ profile: 'full', distribution: 'docker' }, '1.2.3', {}), { component: 'server', distribution: 'docker' });
  assert.deepEqual(telemetryIdentity({ profile: 'full' }, '1.2.3', {}), { component: 'server', distribution: 'source' });
});
