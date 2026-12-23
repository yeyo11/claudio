/**
 * Harnesses of a project (docs/harnesses.md): what its lock says is applied, and the plan, review
 * and execute round of one operation. The routes are the project's own, so they go to the server
 * the page is scoped to. Libraries and the catalogue are read here only to say, beside an
 * application, whether its library is the public one and when a newer version is offered.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { HarnessCatalog, HarnessExecuteRequest, HarnessLibrariesDocument, HarnessOperationResult, HarnessPlan, HarnessPlanRequest, ProjectHarnesses } from '@claudio/shared';
import { enc, request, type ReadOptions } from '../../api';

export const harnessApi = {
  project: (projectId: string, o: ReadOptions = {}) => request<ProjectHarnesses>(`/projects/${enc(projectId)}/harnesses`, o),
  plan: (projectId: string, body: HarnessPlanRequest, o: ReadOptions = {}) => request<HarnessPlan>(`/projects/${enc(projectId)}/harnesses/plan`, { method: 'POST', body, ...o }),
  execute: (projectId: string, body: HarnessExecuteRequest) => request<HarnessOperationResult>(`/projects/${enc(projectId)}/harnesses/execute`, { method: 'POST', body }),
  libraries: (o: ReadOptions = {}) => request<HarnessLibrariesDocument>('/harness-libraries', o),
  catalog: (o: ReadOptions = {}) => request<HarnessCatalog>('/harnesses', o),
};

export const harnessKeys = {
  all: ['harnesses'] as const,
  project: (projectId: string) => ['harnesses', 'project', projectId] as const,
  plan: (projectId: string, body: HarnessPlanRequest | null) => ['harnesses', 'plan', projectId, body] as const,
  libraries: ['harnesses', 'libraries'] as const,
  catalog: ['harnesses', 'catalog'] as const,
};

/**
 * What the lock holds and how each application stands. A minute is as stale as it is allowed to be;
 * `enabled` keeps a project that is no repository from asking.
 */
export function useProjectHarnesses(projectId: string, enabled = true) {
  return useQuery({
    queryKey: harnessKeys.project(projectId),
    queryFn: ({ signal }) => harnessApi.project(projectId, { signal }),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useHarnessLibraries() {
  return useQuery({ queryKey: harnessKeys.libraries, queryFn: ({ signal }) => harnessApi.libraries({ signal }), staleTime: 60_000, retry: false });
}

/** Versions and their dates, for "published on … and offered since …" */
export function useHarnessCatalog(enabled = true) {
  return useQuery({ queryKey: harnessKeys.catalog, queryFn: ({ signal }) => harnessApi.catalog({ signal }), enabled, staleTime: 60_000, retry: false });
}

/**
 * A plan is computed once per request and held by the server for an hour. It is a POST, but it
 * writes nothing, so it reads as a query: the same request is the same plan, and a plan that came
 * back is not fetched again by the page being looked at. A new answer to a conflict is a new
 * request: the plan before it stays on screen, dimmed, until the next one is there.
 */
export function useHarnessPlan(projectId: string, body: HarnessPlanRequest | null) {
  return useQuery({
    queryKey: harnessKeys.plan(projectId, body),
    queryFn: async ({ signal }) => {
      if (!body) throw new Error('no operation to plan');
      return harnessApi.plan(projectId, body, { signal });
    },
    enabled: body !== null,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  });
}
