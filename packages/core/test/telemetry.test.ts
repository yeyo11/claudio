import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { USAGE_COUNTERS } from '@claudio/shared';
import { readInstallIdentity } from '@claudio/telemetry/install-id';
import { AppSettingsStore } from '../src/app-settings.ts';
import { Db, migrate, TELEMETRY_SCHEMA_VERSION } from '../src/db.ts';
import { loadConfig, type CoreConfig } from '../src/paths.ts';
import { TelemetryService } from '../src/telemetry-service.ts';
import { TELEMETRY_KEEP_ROWS, TelemetryStore } from '../src/telemetry-store.ts';
import { tempConfig } from './helpers.ts';

const DSN = 'http://key@127.0.0.1:9/1';
const NOW = new Date('2026-12-23T12:00:00Z');

/** Text that must never be stored or answered by anything that counts or refuses */
const CANARIES = ['/home/canaryuser/secret-repo', 'canary@example.com', 'sk-ant-canary-0000', 'fix the billing bug for Canary Corp', '203.0.113.7'];

function setup(env: Record<string, string> = {}, config: CoreConfig = tempConfig()) {
  const appSettings = new AppSettingsStore(loadConfig({ CLAUDIO_DATA_DIR: config.dataDir, CLAUDE_CONFIG_DIR: join(config.dataDir, 'claude'), ...env }));
  const db = new Db(config);
  const store = new TelemetryStore(db.connection);
  const service = new TelemetryService({ dataDir: config.dataDir, version: '1.2.3', appSettings, store, env, build: { dsn: DSN } });
  return { service, store, appSettings, db, dataDir: config.dataDir };
}

test('a database from before telemetry gains the outbox and the counts', () => {
  const sql = new DatabaseSync(':memory:');
  migrate(sql, TELEMETRY_SCHEMA_VERSION - 1);
  assert.throws(() => sql.prepare('SELECT * FROM telemetry_outbox'));
  migrate(sql);
  assert.deepEqual(sql.prepare('SELECT * FROM telemetry_outbox').all(), []);
  assert.deepEqual(sql.prepare('SELECT * FROM usage_counts').all(), []);
  sql.close();
});

test('a row is sent by one claimant only, a lost claim comes back, and a dropped row stays dropped', () => {
  const { store, db } = setup();
  const id = store.enqueue('error', '{"level":"error"}', NOW);
  assert.equal(store.claim(id, NOW), true);
  assert.equal(store.claim(id, NOW), false);
  assert.equal(store.releaseClaims(new Date(NOW.getTime() - 1000)), 0);
  assert.equal(store.releaseClaims(new Date(NOW.getTime() + 1000)), 1);
  assert.equal(store.claim(id, NOW), true);
  store.dropPending();
  store.settle(id, 'sent', NOW);
  assert.deepEqual(store.ledger().map((e) => [e.state, e.sentAt]), [['dropped', null]]);
  db.close();
});

test('the ledger keeps a week and a bounded number of rows, newest first', () => {
  const { store, db } = setup();
  store.enqueue('error', '{"n":0}', new Date('2026-12-01T00:00:00Z'));
  for (let n = 1; n <= TELEMETRY_KEEP_ROWS + 5; n += 1) store.enqueue('transaction', `{"n":${String(n)}}`, NOW);
  const ledger = store.ledger();
  assert.equal(ledger.length, TELEMETRY_KEEP_ROWS);
  assert.deepEqual(ledger[0]?.event, { n: TELEMETRY_KEEP_ROWS + 5 });
  assert.equal(ledger.some((e) => e.event?.n === 0), false);
  db.close();
});

test('usage is a count per day and name, and each finished day is taken once', () => {
  const { store, db } = setup();
  store.countUsage('screen.home', new Date('2026-12-22T01:00:00Z'));
  store.countUsage('screen.home', new Date('2026-12-22T23:00:00Z'));
  store.countUsage('screen.chats', NOW);
  assert.deepEqual(store.takeUsage('2026-12-23'), [{ day: '2026-12-22', name: 'screen.home', count: 2 }]);
  assert.deepEqual(store.takeUsage('2026-12-23'), []);
  assert.deepEqual(store.takeUsage('2026-12-24'), [{ day: '2026-12-23', name: 'screen.chats', count: 1 }]);
  db.close();
});

test('usage is counted only once a person asked for it, and only under a name of the list', async () => {
  const { service, store, db } = setup();
  assert.deepEqual(service.countUsage('screen.home'), { counted: false });
  await service.update({ level: 'all' });
  assert.deepEqual(service.countUsage('screen.home'), { counted: true });
  for (const canary of CANARIES) {
    assert.throws(() => service.countUsage(canary), (error: Error) => !error.message.includes(canary));
  }
  assert.deepEqual(store.takeUsage('9999-01-01').map((row) => row.name), ['screen.home']);
  assert.equal(new Set(USAGE_COUNTERS).size, USAGE_COUNTERS.length);
  db.close();
});

test('the state gives a page a DSN only while something may be sent, and creates no installation id', async () => {
  const { service, dataDir, db } = setup();
  const state = service.state();
  assert.deepEqual([state.level, state.dsn, state.installId, state.release, state.environment], ['errors', DSN, null, 'claudio@1.2.3', 'development']);
  const off = await service.update({ level: 'off', noticeSeen: true });
  assert.deepEqual([off.level, off.source, off.dsn, off.noticeSeen], ['off', 'file', null, true]);
  service.regenerateInstallId();
  assert.equal(readInstallIdentity(dataDir), undefined);
  db.close();
});

test('turning telemetry off drops what was waiting and the usage counts', async () => {
  const { service, store, db } = setup();
  await service.update({ level: 'all' });
  store.enqueue('error', '{}');
  service.countUsage('screen.home');
  await service.update({ level: 'off' });
  assert.deepEqual(store.ledger().map((e) => e.state), ['dropped']);
  assert.deepEqual(store.takeUsage('9999-01-01'), []);
  db.close();
});

test('renewing the installation id replaces it and drops what waited under the old one', () => {
  const { service, store, db } = setup();
  const first = service.regenerateInstallId().installId;
  store.enqueue('error', '{}');
  const second = service.regenerateInstallId().installId;
  assert.ok(first && second && first !== second);
  assert.deepEqual(store.ledger().map((e) => e.state), ['dropped']);
  db.close();
});

test('a level the environment holds cannot be changed from the UI, and the refusals of a system win', async () => {
  for (const [env, forcedBy] of [
    [{ CLAUDIO_TELEMETRY: 'errors' }, 'env'],
    [{ DO_NOT_TRACK: '1' }, 'do-not-track'],
    [{ CI: 'true' }, 'ci'],
  ] as const) {
    const { service, db } = setup(env);
    assert.equal(service.state().forcedBy, forcedBy);
    await assert.rejects(service.update({ level: 'all' }), { statusCode: 409 });
    assert.equal((await service.update({ noticeSeen: true })).noticeSeen, true);
    db.close();
  }
});

test('an update names only what it knows, and a refusal repeats none of it back', async () => {
  const { service, db } = setup();
  for (const body of [null, [], { level: CANARIES[0] }, { noticeSeen: CANARIES[1] }]) {
    await assert.rejects(service.update(body), (error: Error & { statusCode?: number }) => error.statusCode === 400 && !CANARIES.some((c) => error.message.includes(c)));
  }
  await assert.rejects(service.update({ installId: 'x' }), { statusCode: 400 });
  db.close();
});

test('the environment spells a level as the consent resolver reads it', () => {
  const level = (value: string) => loadConfig({ CLAUDIO_TELEMETRY: value }).telemetry;
  assert.deepEqual([level('all'), level('1'), level('nope'), level('')], ['all', 'errors', 'off', 'errors']);
});
