// What the device specs share (this file is not a spec: the runner only picks `*.spec.mjs`).
//
// Two peers are two of one person's devices, PC-Yeyo and PC-Rati, each run by a fake `claudio-mesh`
// daemon that forwards to the other over a Unix socket (packages/core/test/fixtures/fake-mesh-pair-daemon.cjs,
// the one the API's tests use): what is real is every byte on the cores' side. A third device,
// Portátil, is in the person's list but never runs: it is off. The gateway refuses everyone under
// auth mode `none`, so both peers ask for a token of the spec's own, and the browser signs in with it.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const DAEMON = readFileSync(fileURLToPath(new URL('../../packages/core/test/fixtures/fake-mesh-pair-daemon.cjs', import.meta.url)), 'utf8');

export const deviceId = (name) => createHash('sha256').update(`fake-device:${name}`).digest('hex');

/** The person's three devices: two peers that run, and one that is off */
export const DEVICES = {
  yeyo: { name: 'PC-Yeyo', device: deviceId('PC-Yeyo') },
  rati: { name: 'PC-Rati', device: deviceId('PC-Rati') },
  off: { name: 'Portátil', device: deviceId('Portátil'), lastSeenMs: Date.now() - 2 * 3_600_000 },
};

/**
 * `export const peerEnv = devicesPeerEnv()`: each peer runs its own fake daemon binary, which knows
 * the other two devices, and asks for the same token. Every run of a spec gets a fresh registry.
 */
export function devicesPeerEnv() {
  const token = randomBytes(24).toString('hex');
  const dir = mkdtempSync(join(tmpdir(), 'claudio-e2e-mesh-'));
  const registry = join(dir, 'registry');
  mkdirSync(registry, { recursive: true });
  const all = Object.values(DEVICES);
  const person = deviceId('person');
  const bin = (self) => {
    const config = { registry, self, person, personName: 'Yeyo', peers: all.filter((d) => d.device !== self.device) };
    const path = join(dir, `fake-mesh-${self.device.slice(0, 8)}`);
    writeFileSync(path, `#!${process.execPath}\nconst CONFIG_JSON = ${JSON.stringify(JSON.stringify(config))};\n${DAEMON}`);
    chmodSync(path, 0o755);
    return path;
  };
  const env = (self) => ({ CLAUDIO_MESH_BIN: bin(self), CLAUDIO_SECRET_KEY: 'ab'.repeat(32), CLAUDIO_AUTH_MODE: 'token', CLAUDIO_AUTH_TOKEN: token });
  return { yeyo: env(DEVICES.yeyo), rati: env(DEVICES.rati) };
}

/** Polls `probe` until it returns something truthy; the wait is a state of the app, never a pause */
export async function until(probe, what, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

/** Signs the tab in to the guarded peer it is looking at: the token is what the sign-in screen would store */
export async function signIn(tab, token, path) {
  await tab.goto('/', 300);
  await tab.eval(`localStorage.setItem('claudio.token', ${JSON.stringify(token)}); return true`);
  await tab.goto(path, 1500);
}

/** Both peers see each other on and serving: the mesh is up on both and the gateway can reach PC-Rati */
export async function bothServing(yeyo) {
  return until(async () => {
    const { status, body } = await yeyo.api.get('/me/devices');
    if (status !== 200 || !Array.isArray(body)) return null;
    const rati = body.find((d) => d.device === DEVICES.rati.device);
    return rati?.online && rati.serves && rati.fit === 'ok' ? body : null;
  }, 'PC-Rati online and serving, as PC-Yeyo sees it', 60_000);
}

/** Opens the switcher's menu (or the phone's sheet) and waits for its items */
export async function openSwitcher(tab) {
  await tab.focus('[data-testid=device-switcher]');
  await tab.press('Enter');
  await tab.waitFor(`return document.querySelectorAll('[data-testid=device-item]').length > 0 || !!document.querySelector('[role=menu]')`, { label: 'the device switcher open' });
}
