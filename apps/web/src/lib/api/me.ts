/**
 * The person and their devices (docs/people.md, docs/me-page.md): who this Claudio is in the mesh,
 * the device list, enrolment, revocation, the recovery file, the profile and the signatures with the
 * person key. They are this Claudio's own, so every call goes to this server (`HUB_API`) whatever
 * the page's scope: another device's pages still list this Claudio's own view of the person.
 *
 * Every query is keyed under `'me'`. The `mesh.*` events refresh them (lib/events.ts): `mesh.status`
 * carries the whole status, which is written straight into the cache; the others mark what they
 * moved stale.
 */
import { useQuery } from '@tanstack/react-query';
import type {
  ApproveEnrolRequest,
  CreatePersonRequest,
  MeshDeviceList,
  MeshEnrolRequest,
  MeshEnrolStarted,
  MeshEnrolWindow,
  MeshProfileView,
  MeshSignatureRequest,
  MeshStatus,
  MeshSettingsView,
  MyDevice,
  RecoverPersonRequest,
  StartEnrolRequest,
  UpdateMeshSettingsRequest,
} from '@claudio/shared';
import { HUB_API } from '@claudio/ui/lib/server-scope';
import { enc, requestAt, requestResponseAt, type ReadOptions } from '../../api';

const hub = <T>(path: string, init: Parameters<typeof requestAt>[2] = {}) => requestAt<T>(HUB_API, path, init);

export const meApi = {
  status: (o: ReadOptions = {}) => hub<MeshStatus>('/me', o),
  createPerson: (body: CreatePersonRequest) => hub<MeshStatus>('/me', { method: 'POST', body }),
  /** The recovery file's text, sealed with the passphrase; it waits for the person's confirmation of the signature */
  recoveryFile: async (passphrase: string): Promise<string> => (await requestResponseAt(HUB_API, '/me/recovery-file', { method: 'POST', body: { passphrase } })).text(),
  recover: (body: RecoverPersonRequest) => hub<MeshStatus>('/me/recover', { method: 'POST', body }),
  /** Kicks the daemon again: a binary installed meanwhile, or one that kept dying, gets another start */
  checkAgain: () => hub<MeshSettingsView>('/me/settings', { method: 'PUT', body: {} }),
  /** How the daemon runs here; the relay's token is write-only, the view says only whether one is kept */
  settings: (o: ReadOptions = {}) => hub<MeshSettingsView>('/me/settings', o),
  updateSettings: (body: UpdateMeshSettingsRequest) => hub<MeshSettingsView>('/me/settings', { method: 'PUT', body }),

  devices: (o: ReadOptions = {}) => hub<MeshDeviceList>('/devices', o),
  myDevices: (o: ReadOptions = {}) => hub<MyDevice[]>('/me/devices', o),
  rename: (id: string, name: string) => hub<MeshDeviceList>(`/devices/${enc(id)}`, { method: 'PATCH', body: { name } }),
  revoke: (id: string, reason: string | null) => hub<MeshDeviceList>(`/devices/${enc(id)}${reason ? `?reason=${enc(reason)}` : ''}`, { method: 'DELETE' }),
  forget: (id: string) => hub<MeshDeviceList>(`/devices/${enc(id)}/forget`, { method: 'POST' }),

  enrolOpen: () => hub<MeshEnrolWindow>('/devices/enrol/open', { method: 'POST', body: {} }),
  enrolClose: () => hub<{ ok: true }>('/devices/enrol/close', { method: 'POST' }),
  enrolPending: (o: ReadOptions = {}) => hub<MeshEnrolRequest[]>('/devices/enrol/pending', o),
  enrolApprove: (body: ApproveEnrolRequest) => hub<{ device: string; name: string }>('/devices/enrol/approve', { method: 'POST', body }),
  enrolDeny: (device: string) => hub<{ ok: true }>('/devices/enrol/deny', { method: 'POST', body: { device } }),
  enrolStart: (body: StartEnrolRequest) => hub<MeshEnrolStarted>('/devices/enrol/start', { method: 'POST', body }),

  profile: (o: ReadOptions = {}) => hub<MeshProfileView>('/me/profile', o),

  signatures: (o: ReadOptions = {}) => hub<MeshSignatureRequest[]>('/me/signatures', o),
  approveSignature: (id: string) => hub<{ ok: true }>(`/me/signatures/${enc(id)}/approve`, { method: 'POST' }),
  denySignature: (id: string) => hub<{ ok: true }>(`/me/signatures/${enc(id)}/deny`, { method: 'POST' }),
};

export const meKeys = {
  all: ['me'] as const,
  status: ['me', 'status'] as const,
  devices: ['me', 'devices'] as const,
  myDevices: ['me', 'my-devices'] as const,
  pending: ['me', 'enrol-pending'] as const,
  profile: ['me', 'profile'] as const,
  signatures: ['me', 'signatures'] as const,
  settings: ['me', 'settings'] as const,
};

export function useMeshSettings() {
  return useQuery({ queryKey: meKeys.settings, queryFn: ({ signal }) => meApi.settings({ signal }) });
}

/** `GET /me`, which never answers 503: the shell reads it to say whether the mesh runs here (X5) */
export function useMeshStatus(enabled = true) {
  return useQuery({ queryKey: meKeys.status, queryFn: ({ signal }) => meApi.status({ signal }), staleTime: 30_000, retry: false, enabled });
}

/** The mesh runs and this device belongs to a person: the lists can be asked for */
export function isEnrolled(status: MeshStatus | undefined): boolean {
  return status?.availability === 'running' && status.identity?.state === 'enrolled';
}

export function useMeshDevices(enabled: boolean) {
  return useQuery({ queryKey: meKeys.devices, queryFn: ({ signal }) => meApi.devices({ signal }), enabled });
}

/** `every`: how often to ask again, for a page that lives on another device and has no event of its going off */
export function useMyDevices(enabled: boolean, every?: number) {
  return useQuery({ queryKey: meKeys.myDevices, queryFn: ({ signal }) => meApi.myDevices({ signal }), enabled, retry: false, refetchInterval: every ?? false });
}

export function useEnrolPending(enabled: boolean) {
  return useQuery({ queryKey: meKeys.pending, queryFn: ({ signal }) => meApi.enrolPending({ signal }), enabled });
}

export function useMeshProfile(enabled: boolean) {
  return useQuery({ queryKey: meKeys.profile, queryFn: ({ signal }) => meApi.profile({ signal }), enabled, retry: false });
}

/** What waits for the person's confirmation here; only a device that holds the person key has any */
export function useSignatures(enabled: boolean) {
  return useQuery({ queryKey: meKeys.signatures, queryFn: ({ signal }) => meApi.signatures({ signal }), enabled });
}
