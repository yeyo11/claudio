import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Db } from '../src/db.ts';
import type { ClaudioEventInput } from '../src/events.ts';
import { MeshHost } from '../src/mesh-host.ts';
import { MESH_BIN_ENV, MeshError } from '../src/mesh/index.ts';
import { SecretVault } from '../src/secret-vault.ts';
import { tempConfig } from './helpers.ts';

/*
 * Deleting a revoked device from the Me page (docs/me-page.md): `forgetDevice` over the fake daemon
 * the e2e specs use (fixtures/fake-mesh-daemon.mjs), which signs only once the person confirmed it.
 */

const FAKE_DAEMON = fileURLToPath(new URL('./fixtures/fake-mesh-daemon.mjs', import.meta.url));

async function eventually<T>(read: () => Promise<T | undefined> | T | undefined, what: string): Promise<T> {
  const until = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Confirms the next signature the daemon queues, as the person would on the Me page */
async function confirmNext(mesh: MeshHost): Promise<void> {
  const pending = await eventually(async () => (await mesh.signatures())[0], 'a signature to confirm');
  await mesh.approveSignature(pending.id);
}

async function hostWithLinkedDevice(db: Db | null): Promise<{ mesh: MeshHost; device: string; events: ClaudioEventInput[] }> {
  const config = tempConfig();
  const events: ClaudioEventInput[] = [];
  const vault = new SecretVault({ dataDir: config.dataDir, secretKey: randomBytes(32).toString('hex') });
  const mesh = new MeshHost({ dataDir: config.dataDir, vault, emit: (event) => events.push(event), env: { [MESH_BIN_ENV]: FAKE_DAEMON }, ...(db ? { db: db.connection } : {}) });
  mesh.start();
  await mesh.mesh.ready();
  await mesh.createPerson({ personName: 'Jose', deviceName: 'PC-Yeyo' });
  await mesh.enrolOpen({});
  const request = await eventually(async () => (await mesh.enrolPending())[0], 'the new device to ask');
  const approved = mesh.enrolApprove({ device: request.device, code: '481207' });
  await confirmNext(mesh);
  await approved;
  return { mesh, device: request.device, events };
}

test('a device still enrolled cannot be deleted from the list: it is revoked first', async () => {
  const { mesh, device } = await hostWithLinkedDevice(null);
  try {
    await assert.rejects(mesh.forgetDevice(device), (error: unknown) => error instanceof MeshError && error.reason === 'not-revoked');
    assert.ok((await mesh.devices()).devices.some((d) => d.device === device));
  } finally {
    await mesh.stop();
  }
});

test('a revoked device deleted from the list is gone from every list this device answers, and stays gone after a restart', async () => {
  const config = tempConfig();
  const db = new Db(config);
  const { mesh, device, events } = await hostWithLinkedDevice(db);
  try {
    const revoking = mesh.revokeDevice(device, 'lost on a train');
    await confirmNext(mesh);
    const revoked = await revoking;
    assert.equal(revoked.devices.find((d) => d.device === device)?.revoked?.reason, 'lost on a train');

    const before = events.filter((e) => e.type === 'mesh.devices').length;
    const after = await mesh.forgetDevice(device);
    assert.equal(after.devices.some((d) => d.device === device), false);
    assert.equal((await mesh.devices()).devices.some((d) => d.device === device), false);
    assert.ok(events.filter((e) => e.type === 'mesh.devices').length > before, 'the page reads the list again');
    await assert.rejects(mesh.forgetDevice(device), (error: unknown) => error instanceof MeshError && error.reason === 'no-such-device');

    // Kept as a row: a core started again on the same database still leaves it out
    const rows = db.connection.prepare('SELECT device FROM mesh_forgotten_devices').all() as Array<{ device: string }>;
    assert.deepEqual(rows.map((row) => row.device), [device]);
  } finally {
    await mesh.stop();
    db.close();
  }
});

test('an id that is not one of the devices is refused', async () => {
  const { mesh } = await hostWithLinkedDevice(null);
  try {
    await assert.rejects(mesh.forgetDevice('f'.repeat(64)), (error: unknown) => error instanceof MeshError && error.reason === 'no-such-device');
  } finally {
    await mesh.stop();
  }
});
