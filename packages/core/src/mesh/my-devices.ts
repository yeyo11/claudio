import type { MeshDeviceKind, MyDevice } from '@claudio/shared';
import { apiFit, LOCAL_API_RANGE } from './forward.ts';
import type { MeshIdentityStatus, MeshPresence } from './protocol.ts';

/*
 * The person's devices as this one sees them (plan §7.5, docs/mesh-devices.md): this device first,
 * then each other with its presence, the API range its core serves forwarded requests with, and
 * whether this device's web can drive it. A device out of range is shown as such, never opened.
 */

const KINDS: readonly string[] = ['desktop', 'laptop', 'server'] satisfies MeshDeviceKind[];
const kindOf = (kind: string | null | undefined): MeshDeviceKind | null => (kind && KINDS.includes(kind) ? (kind as MeshDeviceKind) : null);

/** `GET /me/devices`: this device first (`kind` as this core detected it), then the others as presence lists them */
export function myDevices(identity: Pick<MeshIdentityStatus, 'deviceId' | 'deviceName'> | null, presence: MeshPresence[], serving: boolean, kind: MeshDeviceKind | null = null): MyDevice[] {
  const self: MyDevice[] = identity?.deviceId
    ? [
        {
          device: identity.deviceId,
          name: identity.deviceName ?? '',
          self: true,
          online: true,
          sinceMs: null,
          lastSeenMs: null,
          rttMs: null,
          apiVersion: serving ? { ...LOCAL_API_RANGE } : null,
          serves: serving,
          // This web and this core are one build
          fit: 'ok',
          kind,
        },
      ]
    : [];
  const others = presence
    .filter((entry) => entry.device !== identity?.deviceId)
    .map((entry): MyDevice => {
      const range = entry.online ? (entry.apiVersion ?? null) : null;
      return {
        device: entry.device,
        name: entry.name,
        self: false,
        online: entry.online,
        sinceMs: entry.sinceMs,
        lastSeenMs: entry.lastSeenMs,
        rttMs: entry.rttMs,
        via: entry.online ? (entry.via ?? null) : null,
        apiVersion: range ? { current: range.current, min: range.min } : null,
        serves: range !== null,
        fit: apiFit(range),
        kind: kindOf(entry.kind),
      };
    });
  return [...self, ...others];
}
