import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { ensureInstallIdentity, INSTALL_ID_FILE, readInstallIdentity, regenerateInstallIdentity } from '../src/install-id.ts';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fresh = (): string => mkdtempSync(join(tmpdir(), 'claudio-telemetry-'));

test('asking which id there is does not make one', () => {
  const dir = fresh();
  assert.equal(readInstallIdentity(dir), undefined);
  assert.deepEqual(readdirSync(dir), []);
});

test('the id is random, kept across starts and readable by its owner alone', () => {
  const dir = join(fresh(), 'not-made-yet');
  const first = ensureInstallIdentity(dir);
  assert.match(first.installId, UUID_V4);
  assert.deepEqual(ensureInstallIdentity(dir), first);
  assert.deepEqual(readInstallIdentity(dir), first);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, INSTALL_ID_FILE), 'utf8')) as object), ['installId', 'createdAt']);
  assert.equal(statSync(join(dir, INSTALL_ID_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), [INSTALL_ID_FILE], 'no temporary file stays behind');
  assert.notEqual(ensureInstallIdentity(fresh()).installId, first.installId);
});

test("it is never the server's identity to its paired devices", () => {
  const dir = fresh();
  const instance = '550e8400-e29b-41d4-a716-446655440000';
  writeFileSync(join(dir, 'instance.json'), JSON.stringify({ instanceId: instance }));
  assert.notEqual(ensureInstallIdentity(dir).installId, instance);
});

test('regenerating writes another id, and the old one is gone', () => {
  const dir = fresh();
  const before = ensureInstallIdentity(dir);
  const after = regenerateInstallIdentity(dir);
  assert.notEqual(after.installId, before.installId);
  assert.deepEqual(ensureInstallIdentity(dir), after);
  assert.equal(readFileSync(join(dir, INSTALL_ID_FILE), 'utf8').includes(before.installId), false);
  assert.deepEqual(readdirSync(dir), [INSTALL_ID_FILE]);
});

test('a file that cannot be read is replaced, and what it held is not sent as an id', () => {
  for (const content of ['', '{', 'null', '{"installId":"zoraida@quillberg.example"}', '{"installId":7}']) {
    const dir = fresh();
    writeFileSync(join(dir, INSTALL_ID_FILE), content);
    const made = ensureInstallIdentity(dir);
    assert.match(made.installId, UUID_V4, content);
    assert.deepEqual(readInstallIdentity(dir), made);
  }
});

test('processes that start together on one data dir agree on the id', async () => {
  const dir = fresh();
  mkdirSync(dir, { recursive: true });
  const code = `import { ensureInstallIdentity } from ${JSON.stringify(new URL('../src/install-id.ts', import.meta.url).href)}; process.stdout.write(ensureInstallIdentity(${JSON.stringify(dir)}).installId);`;
  const run = promisify(execFile);
  const ids = await Promise.all(Array.from({ length: 6 }, async () => (await run(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { cwd: new URL('..', import.meta.url) })).stdout));
  assert.equal(new Set(ids).size, 1, ids.join(' '));
  assert.equal(readInstallIdentity(dir)?.installId, ids[0]);
});
