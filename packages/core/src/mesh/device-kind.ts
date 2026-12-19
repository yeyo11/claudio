import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MeshDeviceKind, ServerProfile } from '@claudio/shared';

/*
 * What kind of machine this device is, for its mark on the person's other devices (decision X1 C,
 * docs/me-page.md). Detected here, said to the daemon with `presence.setKind`, and carried with the
 * device's status (docs/mesh-daemon.md, "Transport and presence").
 */

/** `CLAUDIO_DEVICE_KIND`: the person says what the machine is when the guess is wrong */
export const DEVICE_KIND_ENV = 'CLAUDIO_DEVICE_KIND';

const KINDS: readonly MeshDeviceKind[] = ['desktop', 'laptop', 'server'];

export interface DeviceKindProbe {
  env: NodeJS.ProcessEnv;
  profile: ServerProfile;
  platform: NodeJS.Platform;
  /** Whether the machine runs on a battery (Linux's power supplies); false where it cannot tell */
  battery: () => boolean;
}

/** Linux lists each power supply under `/sys/class/power_supply` with its `type`; a laptop has a `Battery` */
export function linuxHasBattery(root = '/sys/class/power_supply'): boolean {
  try {
    return readdirSync(root).some((entry) => {
      try {
        return readFileSync(join(root, entry, 'type'), 'utf8').trim() === 'Battery';
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/**
 * The override first; then the headless profile is a server, a battery a laptop, and the desktop app
 * (or any machine with a display) a desktop. A full Claudio on Linux with no display and no battery
 * is a server too. A value of the override that names no kind stops nothing: the guess is used.
 */
export function detectDeviceKind(probe: DeviceKindProbe): MeshDeviceKind {
  const forced = probe.env[DEVICE_KIND_ENV]?.trim().toLowerCase();
  if (forced && (KINDS as readonly string[]).includes(forced)) return forced as MeshDeviceKind;
  if (probe.profile === 'headless') return 'server';
  if (probe.platform === 'linux' && probe.battery()) return 'laptop';
  if (probe.platform !== 'linux') return 'desktop';
  const desktopApp = Boolean(probe.env.CLAUDIO_DESKTOP_TOKEN?.trim());
  const display = Boolean(probe.env.DISPLAY?.trim() || probe.env.WAYLAND_DISPLAY?.trim());
  return desktopApp || display ? 'desktop' : 'server';
}
