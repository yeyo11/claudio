/**
 * The settings of the private space between the person's own devices (docs/my-devices-channel.md), per
 * device: what this device keeps and the optional caps on what one chat writes (`my-devices.json`), and
 * whether a message from another of the person's chats starts a turn (`ownDevices` in `mesh-wake.json`).
 * No limit is on unless the person turns it on: every value is null until then.
 */
import { useQuery } from '@tanstack/react-query';
import type { MyDevicesSettings, MyDevicesSettingsPreview, OwnDevicesWakePolicy, UpdateMyDevicesSettingsRequest, UpdateOwnDevicesWakePolicyRequest } from '@claudio/shared';
import { HUB_API } from '@claudio/ui/lib/server-scope';
import { requestAt, type ReadOptions } from '../../api';

const hub = <T>(path: string, init: Parameters<typeof requestAt>[2] = {}) => requestAt<T>(HUB_API, path, init);

export const myDevicesSettingsApi = {
  settings: (o: ReadOptions = {}) => hub<MyDevicesSettings>('/me/my-devices/settings', o),
  setSettings: (body: UpdateMyDevicesSettingsRequest) => hub<MyDevicesSettings>('/me/my-devices/settings', { method: 'PUT', body }),
  /** How many ops these settings' retention would delete on this device now; nothing is saved */
  preview: (body: UpdateMyDevicesSettingsRequest) => hub<MyDevicesSettingsPreview>('/me/my-devices/settings/preview', { method: 'POST', body }),
  wake: (o: ReadOptions = {}) => hub<OwnDevicesWakePolicy>('/me/my-devices/wake', o),
  setWake: (body: UpdateOwnDevicesWakePolicyRequest) => hub<OwnDevicesWakePolicy>('/me/my-devices/wake', { method: 'PUT', body }),
};

export const myDevicesSettingsKeys = {
  settings: ['me', 'my-devices-settings'] as const,
  wake: ['me', 'my-devices-wake'] as const,
};

export function useMyDevicesSettings(enabled: boolean) {
  return useQuery({ queryKey: myDevicesSettingsKeys.settings, queryFn: ({ signal }) => myDevicesSettingsApi.settings({ signal }), enabled, retry: false });
}

export function useOwnDevicesWake(enabled: boolean) {
  return useQuery({ queryKey: myDevicesSettingsKeys.wake, queryFn: ({ signal }) => myDevicesSettingsApi.wake({ signal }), enabled, retry: false });
}
