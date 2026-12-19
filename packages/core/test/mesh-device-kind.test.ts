import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { MESH_DATA_DIR, MeshHost, MeshRequestError, parseTakes } from '../src/mesh-host.ts';
import { detectDeviceKind, linuxHasBattery, MESH_BIN_ENV, type DeviceKindProbe } from '../src/mesh/index.ts';
import { SecretVault } from '../src/secret-vault.ts';
import { tempConfig } from './helpers.ts';

/*
 * The two gaps of the Me page (docs/me-page.md): a device's kind, detected here and served in
 * `GET /me/devices` for every device, and what the approver chose a new device takes, handed to the
 * daemon with the approval. Over the fake daemon the e2e specs use (fixtures/fake-mesh-daemon.mjs).
 */

const FAKE_DAEMON = fileURLToPath(new URL('./fixtures/fake-mesh-daemon.mjs', import.meta.url));

const probe = (over: Partial<DeviceKindProbe> = {}): DeviceKindProbe => ({ env: {}, profile: 'full', platform: 'linux', battery: () => false, ...over });

test('a device is a server headless or without a display, a laptop on a battery, a desktop otherwise, and the override wins', () => {
  assert.equal(detectDeviceKind(probe({ profile: 'headless', battery: () => true })), 'server');
  assert.equal(detectDeviceKind(probe({ battery: () => true, env: { CLAUDIO_DESKTOP_TOKEN: 'x'.repeat(32) } })), 'laptop');
  assert.equal(detectDeviceKind(probe({ env: { CLAUDIO_DESKTOP_TOKEN: 'x'.repeat(32) } })), 'desktop');
  assert.equal(detectDeviceKind(probe({ env: { WAYLAND_DISPLAY: 'wayland-0' } })), 'desktop');
  assert.equal(detectDeviceKind(probe()), 'server');
  assert.equal(detectDeviceKind(probe({ platform: 'darwin' })), 'desktop');
  assert.equal(detectDeviceKind(probe({ profile: 'headless', env: { CLAUDIO_DEVICE_KIND: ' Laptop ' } })), 'laptop');
  // An override that names no kind is ignored, not fatal
  assert.equal(detectDeviceKind(probe({ profile: 'headless', env: { CLAUDIO_DEVICE_KIND: 'toaster' } })), 'server');
});

test('a battery is any power supply of type Battery; a machine without the directory has none', () => {
  const root = mkdtempSync(join(tmpdir(), 'power-'));
  mkdirSync(join(root, 'AC'));
  writeFileSync(join(root, 'AC', 'type'), 'Mains\n');
  assert.equal(linuxHasBattery(root), false);
  mkdirSync(join(root, 'BAT0'));
  writeFileSync(join(root, 'BAT0', 'type'), 'Battery\n');
  assert.equal(linuxHasBattery(root), true);
  assert.equal(linuxHasBattery(join(root, 'missing')), false);
});

test('what a new device takes: the kinds left out are taken, and a wrong shape is refused with 400', () => {
  assert.deepEqual(parseTakes({ plugins: false, claudioSettings: false }), { plugins: false, mcpServers: true, userFiles: true, settings: true, claudioSettings: false });
  for (const bad of [null, 'all', { secrets: true }, { plugins: 'no' }]) {
    assert.throws(() => parseTakes(bad), (error: unknown) => error instanceof MeshRequestError && error.statusCode === 400);
  }
});

async function eventually<T>(read: () => Promise<T | undefined> | T | undefined, what: string): Promise<T> {
  const until = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test('the approval hands the daemon what the new device takes, and every device of GET /me/devices has its kind', async () => {
  const config = tempConfig();
  const vault = new SecretVault({ dataDir: config.dataDir, secretKey: randomBytes(32).toString('hex') });
  const mesh = new MeshHost({ dataDir: config.dataDir, vault, emit: () => undefined, env: { [MESH_BIN_ENV]: FAKE_DAEMON }, deviceKind: 'desktop' });
  mesh.start();
  try {
    await mesh.mesh.ready();
    await mesh.createPerson({ personName: 'Jose', deviceName: 'PC-Yeyo' });
    await mesh.enrolOpen({});
    const request = await eventually(async () => (await mesh.enrolPending())[0], 'the new device to ask');
    const approved = mesh.enrolApprove({ device: request.device, code: '481207', takes: { plugins: false, settings: false } });
    const signature = await eventually(async () => (await mesh.signatures())[0], 'the signature');
    assert.deepEqual(signature.data.takes, { plugins: false, mcpServers: true, userFiles: true, settings: false, claudioSettings: true });
    await mesh.approveSignature(signature.id);
    await approved;

    const devices = await mesh.myDevices();
    assert.deepEqual(devices.map((d) => [d.self, d.kind]), [[true, 'desktop'], [false, 'laptop']]);
    // This device said its kind to its daemon once it ran enrolled
    const state = (): { kind?: string } => JSON.parse(readFileSync(join(config.dataDir, MESH_DATA_DIR, 'fake-mesh-state.json'), 'utf8')) as { kind?: string };
    await eventually(() => (state().kind === 'desktop' ? true : undefined), 'the kind said to the daemon');
  } finally {
    await mesh.stop();
  }
});
