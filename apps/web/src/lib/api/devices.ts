/**
 * The person's devices seen together (docs/mesh-devices.md, docs/devices-ui.md): the aggregated
 * lists, the waiting requests of every device, Update all my devices and its automatic runs. Like
 * the rest of the person's routes they are this Claudio's own, so every call goes to the hub
 * (`HUB_API`) whatever the page's scope; a write to another device's chat goes through the mesh
 * gateway (`/forward/<device>/api/…`), as the person through this device.
 */
import { useQuery } from '@tanstack/react-query';
import type {
  DeviceAutoUpdateView,
  MyDevicesChats,
  MyDevicesNotifications,
  MyDevicesOrchestrations,
  MyDevicesUpdate,
  PermissionDecision,
  UpdateDeviceAutoUpdateRequest,
} from '@claudio/shared';
import { HUB_API } from '@claudio/ui/lib/server-scope';
import { enc, requestAt, type ReadOptions } from '../../api';

const hub = <T>(path: string, init: Parameters<typeof requestAt>[2] = {}) => requestAt<T>(HUB_API, path, init);

export const devicesApi = {
  chats: (o: ReadOptions = {}) => hub<MyDevicesChats>('/me/devices/chats', o),
  orchestrations: (o: ReadOptions = {}) => hub<MyDevicesOrchestrations>('/me/devices/orchestrations', o),
  notifications: (o: ReadOptions = {}) => hub<MyDevicesNotifications>('/me/devices/notifications', o),
  /** What Update all my devices would do on each device, asked without changing anything */
  updatePlan: (o: ReadOptions = {}) => hub<MyDevicesUpdate>('/me/devices/update', o),
  update: () => hub<MyDevicesUpdate>('/me/devices/update', { method: 'POST' }),
  autoUpdate: (o: ReadOptions = {}) => hub<DeviceAutoUpdateView>('/me/devices/auto-update', o),
  setAutoUpdate: (body: UpdateDeviceAutoUpdateRequest) => hub<DeviceAutoUpdateView>('/me/devices/auto-update', { method: 'PUT', body }),
  /** Answers a permission request of a chat on another device, through this device's gateway */
  answerOn: (device: string, chatId: string, requestId: string, decision: PermissionDecision) =>
    hub<unknown>(`/forward/${enc(device)}/api/chats/${enc(chatId)}/permissions/${enc(requestId)}`, { method: 'POST', body: decision }),
};

export const devicesKeys = {
  chats: ['me', 'devices-view', 'chats'] as const,
  orchestrations: ['me', 'devices-view', 'orchestrations'] as const,
  notifications: ['me', 'devices-view', 'notifications'] as const,
  updatePlan: ['me', 'devices-update-plan'] as const,
  autoUpdate: ['me', 'devices-auto-update'] as const,
};

/**
 * There is no live event for the aggregated views (docs/mesh-devices.md): the lists refresh on their
 * own, slowly, and on demand. A device answers within 5 s or is said to be missing.
 */
const VIEW_REFRESH_MS = 30_000;

export function useDevicesChats(enabled: boolean) {
  return useQuery({ queryKey: devicesKeys.chats, queryFn: ({ signal }) => devicesApi.chats({ signal }), enabled, retry: false, refetchInterval: VIEW_REFRESH_MS });
}

export function useDevicesOrchestrations(enabled: boolean) {
  return useQuery({ queryKey: devicesKeys.orchestrations, queryFn: ({ signal }) => devicesApi.orchestrations({ signal }), enabled, retry: false, refetchInterval: VIEW_REFRESH_MS });
}

/** What waits on every device; the bell asks for it while the mesh runs and this device is enrolled */
export function useDevicesNotifications(enabled: boolean) {
  return useQuery({ queryKey: devicesKeys.notifications, queryFn: ({ signal }) => devicesApi.notifications({ signal }), enabled, retry: false, refetchInterval: VIEW_REFRESH_MS, staleTime: 10_000 });
}

export function useUpdatePlan(enabled: boolean) {
  // Every opening of the dialog reads it again: what a device would do changes as it downloads
  return useQuery({ queryKey: devicesKeys.updatePlan, queryFn: ({ signal }) => devicesApi.updatePlan({ signal }), enabled, retry: false, staleTime: 0, gcTime: 0 });
}

export function useAutoUpdate(enabled: boolean) {
  return useQuery({ queryKey: devicesKeys.autoUpdate, queryFn: ({ signal }) => devicesApi.autoUpdate({ signal }), enabled, retry: false });
}
