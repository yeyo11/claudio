import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig, MESH_BIN_ENV, MESH_SETTINGS_FILE } from '@claudio/core';
import type { ClaudioEvent, MeshEnrolRequest, MeshEnrolStarted, MeshProfileEvent, MeshProfileView, MeshStatus } from '@claudio/shared';
import { buildApp } from '../src/app.ts';
import { confirmEverySignature } from '../../../packages/core/test/mesh-confirm.ts';

/*
 * The person's profile over two real `claudio-mesh` daemons (docs/mesh-profile.md): wrappers A and B
 * on loopback with relays off, B enrolled by its code. A tool preset saved on A reaches B through
 * B's own store and is not sent back; a CLAUDE.md written on A is held back on B by the CLI canary,
 * which has not run there, and `GET /me/profile` says so; a vault secret travels only once both
 * devices switched it on, and no answer carries its value. The binary is CLAUDIO_MESH_TEST_BIN, then
 * CLAUDIO_MESH_BIN, then the crate's debug build (built with cargo when it is on the PATH); skipped in
 * CI without one.
 */

const CRATE = resolve(fileURLToPath(new URL('../../../crates/claudio-mesh', import.meta.url)));
const BUILT = join(CRATE, 'target', 'debug', 'claudio-mesh');
const BUILD_TIMEOUT_MS = 12 * 60_000;
const TOKEN = 'perm-token-that-never-shows';

function daemonBinary(): { bin: string; build: boolean } | { skip: string } {
  const given = process.env.CLAUDIO_MESH_TEST_BIN || process.env[MESH_BIN_ENV];
  if (given) return { bin: given, build: false };
  if (process.env.CI && !existsSync(BUILT)) return { skip: `CI builds no claudio-mesh binary; set CLAUDIO_MESH_TEST_BIN or ${MESH_BIN_ENV} to run this` };
  const probe = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return existsSync(BUILT) ? { bin: BUILT, build: false } : { skip: 'no claudio-mesh binary, and cargo is not on the PATH' };
  return { bin: BUILT, build: true };
}

const found = daemonBinary();
const scratch = mkdtempSync(join(tmpdir(), 'me-profile-'));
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
  core: Core;
  configDir: string;
  events: ClaudioEvent[];
  send: (method: string, url: string, body?: unknown) => Promise<{ status: number; body: unknown; text: string }>;
  get: <T>(url: string) => Promise<T>;
}

async function wrapper(name: string, bin: string): Promise<Wrapper> {
  const root = join(scratch, name);
  const dataDir = join(root, 'data');
  const configDir = join(root, 'claude');
  // The watcher watches the default account's dir only when it exists, as an install's does
  for (const dir of [dataDir, configDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, MESH_SETTINGS_FILE), JSON.stringify({ binPath: bin, relay: 'off', bind: ['127.0.0.1:0'] }));
  const core = new Core(
    loadConfig({
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: configDir,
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
  // The person confirms what the person key signs as soon as it waits: these tests are about something else
  confirmEverySignature((listener) => core.mesh.onEvent(listener), (id) => core.mesh.approveSignature(id));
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
    return { status: res.statusCode, body: parsed, text: res.body };
  };
  const get = async <T,>(url: string): Promise<T> => {
    const res = await send('GET', url);
    assert.equal(res.status, 200, `GET ${url}: ${res.text}`);
    return res.body as T;
  };
  await until(`${name}'s mesh running`, async () => (await get<MeshStatus>('/api/me')).availability === 'running');
  return { core, configDir, events, send, get };
}

const profileEvents = (w: Wrapper): MeshProfileEvent[] => w.events.filter((e): e is MeshProfileEvent => e.type === 'mesh.profile');

/** `GET /me/profile` once the profile runs there: the identity is read again until the profile key arrived */
async function profileOf(w: Wrapper): Promise<MeshProfileView> {
  await until('the profile key', async () => (await w.get<MeshStatus>('/api/me')).identity?.holdsProfileKey);
  const res = await until('the profile', async () => {
    const r = await w.send('GET', '/api/me/profile');
    return r.status === 200 ? r : null;
  });
  return res.body as MeshProfileView;
}

test("the person's profile travels between two cores: Claudio's documents applied, CLI writes held back by the canary, secrets only once switched on", { timeout: BUILD_TIMEOUT_MS + 180_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  if (!('bin' in found)) return;
  if (found.build) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }

  // ---- A creates the person; B joins by its code, without the person key
  const a = await wrapper('A', found.bin);
  assert.equal((await a.send('GET', '/api/me/profile')).status, 409, 'no profile before there is a person');
  assert.equal((await a.send('POST', '/api/me', { personName: 'Jose', deviceName: 'A' })).status, 201);
  const qr = await until('A to show its QR payload', async () => (await a.get<MeshStatus>('/api/me')).identity?.qr);
  const aId = (await a.get<MeshStatus>('/api/me')).identity?.deviceId ?? '';
  const b = await wrapper('B', found.bin);
  assert.equal((await a.send('POST', '/api/devices/enrol/open', {})).status, 200);
  const started = (await b.send('POST', '/api/devices/enrol/start', { qr, deviceName: 'B' })).body as MeshEnrolStarted;
  await until('the request on A', async () => (await a.get<MeshEnrolRequest[]>('/api/devices/enrol/pending')).some((r) => r.device === started.deviceId));
  assert.equal((await a.send('POST', '/api/devices/enrol/approve', { device: started.deviceId, code: started.code })).status, 200);
  await until('B enrolled', async () => (await b.get<MeshStatus>('/api/me')).identity?.state === 'enrolled');
  await profileOf(a);
  await profileOf(b);

  // ---- A saves a tool preset in Settings and writes its CLAUDE.md in a terminal
  const preset = await a.send('PUT', '/api/config/tool-presets/docs-only', { name: 'Docs only', allowedTools: ['Read', 'Grep'] });
  assert.equal(preset.status, 200, preset.text);
  writeFileSync(join(a.configDir, 'CLAUDE.md'), '# Jose\nAnswer in Spanish.\n');

  await until('the preset on B', () => b.core.toolPresets.get('docs-only'), 30_000);
  assert.deepEqual(b.core.toolPresets.get('docs-only')?.allowedTools, ['Read', 'Grep']);
  const changed = await until('B told its stream', () => profileEvents(b).find((e) => e.change === 'changed' && e.from === aId));
  assert.ok(changed.items.length > 0);
  await until('B applied and said so', () => profileEvents(b).some((e) => e.change === 'applied' && e.items.includes('claudio:tool-presets')));

  const onB = await until('both items on B', async () => {
    const view = await profileOf(b);
    // A pass that came after the preset was applied reads it `unchanged`: either says it is here
    return view.items.some((i) => i.item === 'file:CLAUDE.md' && i.result) && view.items.some((i) => i.item === 'claudio:tool-presets' && i.result) ? view : null;
  });
  const claude = onB.items.find((i) => i.item === 'file:CLAUDE.md');
  assert.equal(claude?.from?.device, aId);
  assert.equal(claude?.from?.deviceName, 'A');
  assert.equal(claude?.from?.origin, 'terminal');
  assert.equal(claude?.result?.outcome, 'canary-pending', 'the canary has not run for this CLI here, so no CLI file is written');
  assert.equal(existsSync(join(b.configDir, 'CLAUDE.md')), false);
  assert.ok(onB.lastApply?.notApplied.some((r) => r.item === 'file:CLAUDE.md' && r.outcome === 'canary-pending'));
  assert.ok(onB.blocked.some((k) => k.kind === 'file'));
  assert.equal(JSON.stringify(onB).includes('Answer in Spanish'), false, 'no value in the view');

  // No ping-pong: B applied A's preset and sent nothing back
  await new Promise((r) => setTimeout(r, 1_500));
  const onA = await profileOf(a);
  assert.equal(onA.items.find((i) => i.item === 'claudio:tool-presets')?.from?.device, aId);

  // ---- A vault secret travels only once both devices switched it on, and never shows
  await a.core.vault.set('youtrack', { YOUTRACK_HOST: 'https://yt.example', YOUTRACK_TOKEN: TOKEN });
  const listed = await profileOf(a);
  assert.deepEqual(listed.secrets, ['secret:youtrack']);
  const switched = await a.send('PUT', '/api/me/profile/switches', { secrets: { 'secret:youtrack': true } });
  assert.equal(switched.status, 200, switched.text);
  assert.equal((switched.body as MeshProfileView).switches.secrets['secret:youtrack'], true);
  const arrived = await until('the secret item on B', async () => (await profileOf(b)).items.find((i) => i.item === 'secret:youtrack'));
  assert.equal(arrived.on, false, 'off on B until switched on there');
  assert.equal(b.core.vault.get('youtrack').YOUTRACK_TOKEN, undefined);
  const onHere = await b.send('PUT', '/api/me/profile/switches', { secrets: { 'secret:youtrack': true } });
  assert.equal(onHere.status, 200, onHere.text);
  assert.equal(b.core.vault.get('youtrack').YOUTRACK_TOKEN, TOKEN);
  assert.equal((await b.send('PUT', '/api/me/profile/switches', { secrets: { 'file:CLAUDE.md': true } })).status, 400);

  // ---- Apply now
  const applied = await b.send('POST', '/api/me/profile/apply');
  assert.equal(applied.status, 200, applied.text);
  assert.ok((applied.body as MeshProfileView).lastApply);
  for (const text of [switched.text, onHere.text, applied.text, JSON.stringify(b.events), JSON.stringify(a.events)]) assert.equal(text.includes(TOKEN), false, 'no answer or event carries a secret value');
});
