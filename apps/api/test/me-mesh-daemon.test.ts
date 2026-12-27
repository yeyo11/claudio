import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig, MESH_BIN_ENV, MESH_SETTINGS_FILE } from '@claudio/core';
import type { ClaudioEvent, MeshDeviceList, MeshEnrolRequest, MeshEnrolStarted, MeshPresence, MeshSignatureRequest, MeshStatus } from '@claudio/shared';
import { buildApp } from '../src/app.ts';

/*
 * The person's routes over the real `claudio-mesh` daemon (crates/claudio-mesh), built with `cargo
 * build` when cargo is on the PATH (or taken from CLAUDIO_MESH_BIN), skipped otherwise, and in CI unless a binary is given,
 * where a cold build outlasts the per-file timeout. Three wrappers on loopback with relays off: the
 * person created on A and its recovery file downloaded, B enrolled by the code typed on A, renamed
 * and revoked, and C recovered from the file.
 */

const CRATE = resolve(fileURLToPath(new URL('../../../crates/claudio-mesh', import.meta.url)));
const BUILD_TIMEOUT_MS = 12 * 60_000;
const PASSPHRASE = 'correct horse battery staple';

function daemonBinary(): { bin: string } | { skip: string } {
  // CI hands the binary to these tests alone: CLAUDIO_MESH_BIN would reach every other Core too
  const given = process.env.CLAUDIO_MESH_TEST_BIN ?? process.env[MESH_BIN_ENV];
  if (given) return { bin: given };
  // Sluice sets CI too: a binary a local build left behind only needs an incremental build
  if (process.env.CI) return { skip: `CI builds no claudio-mesh binary; set ${MESH_BIN_ENV} to run this` };
  const probe = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return { skip: 'cargo is not on the PATH' };
  return { bin: join(CRATE, 'target', 'debug', 'claudio-mesh') };
}

const found = daemonBinary();
const scratch = mkdtempSync(join(tmpdir(), 'me-mesh-'));
const wrappers: Array<{ app: FastifyInstance; core: Core }> = [];
after(async () => {
  for (const { app, core } of wrappers) {
    await app.close();
    await core.shutdown();
  }
  rmSync(scratch, { recursive: true, force: true });
});

async function until<T>(what: string, probe: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

interface Wrapper {
  app: FastifyInstance;
  core: Core;
  events: ClaudioEvent[];
  get: <T>(url: string) => Promise<T>;
  send: (method: string, url: string, body?: unknown) => Promise<{ status: number; body: unknown; text: string; headers: Record<string, unknown> }>;
}

async function wrapper(name: string, bin: string): Promise<Wrapper> {
  const root = join(scratch, name);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, MESH_SETTINGS_FILE), JSON.stringify({ binPath: bin, relay: 'off', bind: ['127.0.0.1:0'] }));
  const core = new Core(
    loadConfig({
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: dataDir,
      CLAUDIO_SECRET_KEY: randomBytes(32).toString('hex'),
    }),
  );
  // An injected request has no socket for the peer check to find, which `mode: none` refuses on
  // the person key's routes (security.ts, PERSON_KEY_ROUTES): this process is the person here
  core.terminals.peer.check = () => 'not-agent';
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  wrappers.push({ app, core });
  const events: ClaudioEvent[] = [];
  core.events.subscribe((event) => events.push(event));
  const send: Wrapper['send'] = async (method, url, body) => {
    const res = await app.inject({ method: method as 'GET', url, ...(body === undefined ? {} : { payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) });
    let parsed: unknown = null;
    try {
      parsed = res.json();
    } catch {
      parsed = null;
    }
    return { status: res.statusCode, body: parsed, text: res.body, headers: res.headers };
  };
  const get = async <T,>(url: string): Promise<T> => {
    const res = await send('GET', url);
    assert.equal(res.status, 200, `GET ${url}: ${res.text}`);
    return res.body as T;
  };
  await until(`${name}'s mesh running`, async () => (await get<MeshStatus>('/api/me')).availability === 'running');
  return { app, core, events, get, send };
}

const code = (body: unknown): string | undefined => (body as { code?: string } | null)?.code;

/**
 * The person answers on that core what a request would sign with the person key, through the
 * routes a confirmation screen calls, while the request waits for it.
 */
async function confirming(w: Wrapper, request: ReturnType<Wrapper['send']>, decision: 'approve' | 'deny' = 'approve'): ReturnType<Wrapper['send']> {
  const waiting = await until('a signature waiting for the person', async () => (await w.get<MeshSignatureRequest[]>('/api/me/signatures'))[0]);
  await until('announced on the stream', () => w.events.some((e) => e.type === 'mesh.signature' && e.signature.kind === 'pending' && e.signature.request.id === waiting.id));
  const answer = await w.send('POST', `/api/me/signatures/${waiting.id}/${decision}`);
  assert.equal(answer.status, 200, answer.text);
  return request;
}

test('create a person, download and recover the file, enrol a second core by code, rename and revoke it', { timeout: BUILD_TIMEOUT_MS + 180_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  if (!('bin' in found)) return;
  if (!process.env.CLAUDIO_MESH_TEST_BIN && !process.env[MESH_BIN_ENV]) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }

  // ---- A: the first device creates the person
  const a = await wrapper('A', found.bin);
  assert.equal((await a.get<MeshStatus>('/api/me')).identity?.state, 'new');
  const created = await a.send('POST', '/api/me', { personName: 'Jose', deviceName: 'A' });
  assert.equal(created.status, 201, created.text);
  const aStatus = created.body as MeshStatus;
  assert.equal(aStatus.identity?.state, 'enrolled');
  assert.equal(aStatus.identity?.holdsPersonKey, true);
  // holdsPersonKey and holdsProfileKey are flags; any other field named like a key would be key material
  assert.deepEqual([...created.text.matchAll(/"(\w*Key)"\s*:/g)].map((m) => m[1]).filter((k) => !k?.startsWith('holds')), [], 'no key in the answer');
  assert.equal(code((await a.send('POST', '/api/me', { personName: 'Jose', deviceName: 'A' })).body), 'mesh-bad-state', 'one person per device');
  assert.equal((await a.send('POST', '/api/me/recovery-file', { passphrase: 'short' })).status, 400);

  // The recovery file holds the person key: made once the person confirmed it here
  const download = await confirming(a, a.send('POST', '/api/me/recovery-file', { passphrase: PASSPHRASE }));
  assert.equal(download.status, 200, download.text);
  assert.match(String(download.headers['content-disposition']), /attachment/);
  const file = download.text;
  assert.doesNotThrow(() => JSON.parse(file), 'the recovery file is a JSON document');
  await until('A announced its new identity', () => a.events.some((e) => e.type === 'mesh.status' && e.mesh.identity?.state === 'enrolled'));

  const qr = await until('A to show its QR payload', async () => (await a.get<MeshStatus>('/api/me')).identity?.qr);

  // ---- B joins by the code it shows, typed on A
  const b = await wrapper('B', found.bin);
  const window = await a.send('POST', '/api/devices/enrol/open', {});
  assert.equal(window.status, 200, window.text);
  const start = await b.send('POST', '/api/devices/enrol/start', { qr, deviceName: 'B' });
  assert.equal(start.status, 200, start.text);
  const started = start.body as MeshEnrolStarted;
  assert.match(started.code, /^\d{6}$/);
  const pending = await until('the request on A', async () => (await a.get<MeshEnrolRequest[]>('/api/devices/enrol/pending')).find((r) => r.device === started.deviceId));
  assert.equal('code' in pending, false, 'the approving side never shows the code');
  await until('A announced the request', () => a.events.some((e) => e.type === 'mesh.enrol' && e.enrol.kind === 'requested'));

  const wrong = started.code === '000000' ? '000001' : '000000';
  const refused = await a.send('POST', '/api/devices/enrol/approve', { device: started.deviceId, code: wrong });
  assert.equal(refused.status, 400);
  assert.equal(code(refused.body), 'mesh-wrong-code');
  // The code matches: B's certificate waits for the person's confirmation on A
  const approving = a.send('POST', '/api/devices/enrol/approve', { device: started.deviceId, code: started.code });
  const waiting = await until('the enrolment to wait', async () => (await a.get<MeshSignatureRequest[]>('/api/me/signatures'))[0]);
  assert.equal(waiting.kind, 'enrol');
  assert.equal(waiting.data.name, 'B');
  assert.equal((await b.get<MeshStatus>('/api/me')).identity?.state, 'enrolling', 'nothing signed before the confirmation');
  const approved = await confirming(a, approving);
  assert.equal(approved.status, 200, approved.text);
  assert.equal((await a.send('POST', '/api/devices/enrol/close')).status, 200);

  await until('B enrolled', async () => (await b.get<MeshStatus>('/api/me')).identity?.state === 'enrolled');
  // The state is read by polling and the event comes over B's stream: either can land first
  await until('B announced its enrolment', () => b.events.some((e) => e.type === 'mesh.enrol' && e.enrol.kind === 'completed'));
  await until('B online on A', async () => (await a.get<MeshPresence[]>('/api/presence')).some((p) => p.device === started.deviceId && p.online));
  await until('A told the stream B is online', () => a.events.some((e) => e.type === 'mesh.presence' && e.device === started.deviceId && e.online));

  // ---- Renamed and revoked from A
  const refusedRename = await confirming(a, a.send('PATCH', `/api/devices/${started.deviceId}`, { name: 'Stolen' }), 'deny');
  assert.equal(refusedRename.status, 409);
  assert.equal(code(refusedRename.body), 'mesh-signature-denied');
  const renamed = await confirming(a, a.send('PATCH', `/api/devices/${started.deviceId}`, { name: 'Laptop' }));
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal((renamed.body as MeshDeviceList).devices.find((d) => d.device === started.deviceId)?.name, 'Laptop');
  await until('the new name on B', async () => (await b.get<MeshDeviceList>('/api/devices')).devices.some((d) => d.name === 'Laptop'));

  const revoked = await confirming(a, a.send('DELETE', `/api/devices/${started.deviceId}?reason=lost`));
  assert.equal(revoked.status, 200, revoked.text);
  assert.equal((revoked.body as MeshDeviceList).devices.find((d) => d.device === started.deviceId)?.revoked?.reason, 'lost');
  await until('B offline on A', async () => !(await a.get<MeshPresence[]>('/api/presence')).some((p) => p.device === started.deviceId && p.online));
  assert.equal(code((await a.send('DELETE', `/api/devices/${'c'.repeat(64)}`)).body), 'mesh-no-such-device');

  // ---- C comes back as the person from the file
  const c = await wrapper('C', found.bin);
  const wrongPassphrase = await c.send('POST', '/api/me/recover', { file, passphrase: 'not the passphrase at all', deviceName: 'C' });
  assert.equal(wrongPassphrase.status, 400);
  assert.equal(code(wrongPassphrase.body), 'mesh-wrong-passphrase');
  const recovered = await c.send('POST', '/api/me/recover', { file, passphrase: PASSPHRASE, deviceName: 'C' });
  assert.equal(recovered.status, 200, recovered.text);
  const cStatus = recovered.body as MeshStatus;
  assert.equal(cStatus.identity?.state, 'enrolled');
  assert.equal(cStatus.identity?.holdsPersonKey, true);
  assert.equal(cStatus.identity?.person, aStatus.identity?.person, 'the same person');
});
