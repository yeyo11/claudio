/**
 * What the mesh's project screens read and change (docs/mesh-placement.md, docs/mesh-shared-memory.md,
 * docs/mesh-shared-projects.md): placement's setting, *For you* and its snoozes, a project's sharing
 * and its approval rule, and approving or withdrawing a proposed journal entry. Unlike `me.ts`, these
 * go to the page's server: For you and a project's memory are that server's own.
 *
 * Every query is keyed under `'mesh-projects'`; `lib/events.ts` marks them stale on the `workitem.*`,
 * `journal.changed` and `mesh.project` events.
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback } from 'react';
import type {
  ForYouPage,
  ForYouSnooze,
  JournalEntry,
  PlacementSettings,
  SetSharedProjectApprovalRequest,
  SharedProject,
  SharedProjectApproval,
  SharedProjectView,
  SnoozeForYouRequest,
} from '@claudio/shared';
import { enc, request, type ReadOptions } from '../../api';

const qs = (params: Record<string, string | number | undefined>): string => {
  const entries = Object.entries(params).filter((e): e is [string, string | number] => e[1] !== undefined && e[1] !== '');
  return entries.length ? `?${entries.map(([k, v]) => `${k}=${enc(String(v))}`).join('&')}` : '';
};

export const meshProjectsApi = {
  placement: (o: ReadOptions = {}) => request<PlacementSettings>('/me/placement', o),
  forYou: (page: { limit?: number; cursor?: string } = {}, o: ReadOptions = {}) => request<ForYouPage>(`/for-you${qs({ limit: page.limit, cursor: page.cursor })}`, o),
  snooze: (body: SnoozeForYouRequest) => request<ForYouSnooze>('/for-you/snooze', { method: 'POST', body }),
  unsnooze: (key: string) => request<void>(`/for-you/snooze/${enc(key)}`, { method: 'DELETE' }),
  sharedProjects: (o: ReadOptions = {}) => request<SharedProject[]>('/shared-projects', o),
  sharing: (projectId: string, o: ReadOptions = {}) => request<SharedProjectView>(`/projects/${enc(projectId)}/sharing`, o),
  approval: (projectId: string, o: ReadOptions = {}) => request<SharedProjectApproval>(`/projects/${enc(projectId)}/sharing/approval`, o),
  setApproval: (projectId: string, body: SetSharedProjectApprovalRequest) =>
    request<SharedProjectApproval>(`/projects/${enc(projectId)}/sharing/approval`, { method: 'PUT', body }),
  approveEntry: (entryId: string) => request<JournalEntry>(`/journal/${enc(entryId)}/approve`, { method: 'POST' }),
  withdrawEntry: (entryId: string) => request<JournalEntry>(`/journal/${enc(entryId)}/withdraw`, { method: 'POST' }),
};

export const meshProjectKeys = {
  all: ['mesh-projects'] as const,
  placement: ['mesh-projects', 'placement'] as const,
  forYou: ['mesh-projects', 'for-you'] as const,
  forYouPage: (limit: number) => ['mesh-projects', 'for-you', limit] as const,
  sharingAll: ['mesh-projects', 'sharing'] as const,
  sharedProjects: ['mesh-projects', 'sharing', 'list'] as const,
  sharing: (projectId: string) => ['mesh-projects', 'sharing', projectId] as const,
  approval: (projectId: string) => ['mesh-projects', 'sharing', projectId, 'approval'] as const,
};

/** This device's placement setting: the launch form's switch starts from it */
export function usePlacementSetting(enabled = true) {
  return useQuery({ queryKey: meshProjectKeys.placement, queryFn: ({ signal }) => meshProjectsApi.placement({ signal }), staleTime: 60_000, retry: false, enabled });
}

/** *For you*, the first `limit` entries: "Show more" raises the limit rather than paging, so the groups stay whole */
export function useForYou(limit: number, enabled = true) {
  return useQuery({ queryKey: meshProjectKeys.forYouPage(limit), queryFn: ({ signal }) => meshProjectsApi.forYou({ limit }, { signal }), placeholderData: (prev) => prev, enabled });
}

/** Whether a project is shared, and with whom; a project that is not answers `shared: null` */
export function useSharing(projectId: string | null) {
  return useQuery({
    queryKey: meshProjectKeys.sharing(projectId ?? ''),
    queryFn: ({ signal }) => meshProjectsApi.sharing(projectId ?? '', { signal }),
    enabled: Boolean(projectId),
    staleTime: 30_000,
    retry: false,
  });
}

export function useApprovalRule(projectId: string, enabled = true) {
  return useQuery({ queryKey: meshProjectKeys.approval(projectId), queryFn: ({ signal }) => meshProjectsApi.approval(projectId, { signal }), enabled, retry: false });
}

/**
 * A member's name by their person id, from every shared project this device holds: another person's
 * text names them. Null for an id none of them knows (and before the list arrives); the mesh being
 * off leaves every name unknown rather than failing the screen.
 */
export function useMemberName(): (person: string | null | undefined) => string | null {
  const list = useQuery({ queryKey: meshProjectKeys.sharedProjects, queryFn: ({ signal }) => meshProjectsApi.sharedProjects({ signal }), staleTime: 60_000, retry: false });
  const data = list.data;
  return useCallback(
    (person) => {
      if (!person || !data) return null;
      for (const project of data) {
        const member = project.members.find((m) => m.person === person);
        if (member) return member.name;
      }
      return null;
    },
    [data],
  );
}
