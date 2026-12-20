import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

/*
 * Fake `claudio-mesh` daemons that forward between each other, for tests that run whole cores
 * (packages/core/test/mesh-host-forward.test.ts, apps/api/test/mesh-devices.test.ts). Each is a
 * Node script the core's supervisor runs as its daemon binary. It speaks the socket protocol the core
 * uses (docs/mesh-daemon.md): `identity.status` (always enrolled), `presence.list`, `devices.list`,
 * `forward.serve`, `forward.open` and `forward.accept`, and relays tunnel frames byte for byte to the
 * other fake, which hands them to its core as the real target daemon does, with the claim
 * `from: {person, device, deviceName}` and only the allowlisted request headers. What is real is
 * every byte on the cores' side; the iroh hop is a Unix socket here.
 *
 * The fakes find each other through a registry directory: `<device>` holds the socket path while
 * the daemon runs, and `<device>.serving` the API range while its core serves. A test may write
 * both for a phantom device to make it look on, serving or out of range.
 */

export interface FakeDevice {
  device: string;
  name: string;
}

export const fakeDeviceId = (name: string): string => createHash('sha256').update(`fake-device:${name}`).digest('hex');

// The daemon's body is a fixture of its own, so the e2e suite (plain Node) writes the same binaries
const SCRIPT = readFileSync(fileURLToPath(new URL('./fixtures/fake-mesh-pair-daemon.cjs', import.meta.url)), 'utf8');

export interface FakeMesh {
  registry: string;
  devices: FakeDevice[];
  /** The daemon binary for one device: a script that knows the others */
  binFor(device: FakeDevice): string;
  /** Makes a device that runs no daemon look on, and serving `range` when given */
  phantom(device: FakeDevice, range: { current: number; min: number } | null): void;
}

/** Fake daemons for `names`, all of one person, each knowing the others */
export function fakeMesh(dir: string, names: string[]): FakeMesh {
  const registry = join(dir, 'registry');
  mkdirSync(registry, { recursive: true });
  const devices = names.map((name) => ({ device: fakeDeviceId(name), name }));
  const person = fakeDeviceId('person');
  return {
    registry,
    devices,
    binFor(device) {
      const config = { registry, self: device, person, personName: 'Jose', peers: devices.filter((d) => d.device !== device.device) };
      const bin = join(dir, `fake-mesh-${device.name}`);
      writeFileSync(bin, `#!${process.execPath}\nconst CONFIG_JSON = ${JSON.stringify(JSON.stringify(config))};\n${SCRIPT}`);
      chmodSync(bin, 0o755);
      return bin;
    },
    phantom(device, range) {
      writeFileSync(join(registry, device.device), join(dir, 'no-such-socket'));
      if (range) writeFileSync(join(registry, `${device.device}.serving`), JSON.stringify(range));
      else rmSync(join(registry, `${device.device}.serving`), { force: true });
    },
  };
}
