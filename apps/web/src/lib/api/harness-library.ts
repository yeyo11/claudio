/**
 * The harness libraries and their catalogue (docs/harnesses.md): which libraries this Claudio reads,
 * what they hold, and one harness with its permissions and eval report. A project's own harnesses
 * (the Harness tab, plan and execute) are a client of their own.
 *
 * The libraries are a file of this Claudio's data directory, so every call goes to the server the
 * page is scoped to, like the rest of Settings. The catalogue is read whole and filtered on the
 * page: a library holds tens of harnesses, and a filter then answers while the person types.
 */
import { useQuery } from '@tanstack/react-query';
import type { HarnessCatalog, HarnessDetail, HarnessLibrariesDocument, HarnessLibraryInput, Project, ProjectHarnesses } from '@claudio/shared';
import { enc, request, type ReadOptions } from '../../api';
import { ownersByPath, relativeTo, repositoryRoot, type HarnessOwner } from '../../pages/harnesses/model';

/** Reading a library the first time clones it: more than a page's usual time */
const FETCH_MS = 120_000;

export const harnessLibraryApi = {
  libraries: (o: ReadOptions = {}) => request<HarnessLibrariesDocument>('/harness-libraries', o),
  putLibraries: (libraries: HarnessLibraryInput[]) => request<HarnessLibrariesDocument>('/harness-libraries', { method: 'PUT', body: { libraries }, timeoutMs: FETCH_MS }),
  catalog: (o: ReadOptions = {}) => request<HarnessCatalog>('/harnesses', { ...o, timeoutMs: FETCH_MS }),
  detail: (namespace: string, name: string, version?: string, o: ReadOptions = {}) =>
    request<HarnessDetail>(`/harnesses/${enc(namespace)}/${enc(name)}${version ? `?version=${enc(version)}` : ''}`, { ...o, timeoutMs: FETCH_MS }),
  /** The lock's applications of a project: what the Resources tab reads to mark the files a harness wrote */
  project: (projectId: string, o: ReadOptions = {}) => request<ProjectHarnesses>(`/projects/${enc(projectId)}/harnesses`, { ...o, timeoutMs: FETCH_MS }),
};

export const harnessLibraryKeys = {
  all: ['harness-library'] as const,
  libraries: ['harness-library', 'libraries'] as const,
  catalog: ['harness-library', 'catalog'] as const,
  detail: (namespace: string, name: string, version?: string) => ['harness-library', 'detail', namespace, name, version ?? ''] as const,
  project: (projectId: string) => ['harness-library', 'project', projectId] as const,
};

export const useHarnessLibraries = () => useQuery({ queryKey: harnessLibraryKeys.libraries, queryFn: ({ signal }) => harnessLibraryApi.libraries({ signal }) });

/** A library is not re-cloned on every visit: a catalogue read stays fresh for a minute */
export const useHarnessCatalog = () => useQuery({ queryKey: harnessLibraryKeys.catalog, queryFn: ({ signal }) => harnessLibraryApi.catalog({ signal }), staleTime: 60_000 });

export const useHarnessDetail = (namespace: string, name: string, version?: string) =>
  useQuery({ queryKey: harnessLibraryKeys.detail(namespace, name, version), queryFn: ({ signal }) => harnessLibraryApi.detail(namespace, name, version, { signal }), staleTime: 60_000 });

/**
 * The harness that wrote a project's file, for the Resources tab's mark. It is a decoration: a
 * project that is not a repository asks nothing, and a lock that cannot be read (the engine is not
 * loaded, a library is offline) leaves the files unmarked rather than the tab with an error.
 */
export function useHarnessOwnerOf(project: Pick<Project, 'id' | 'path' | 'repo'>): (path: string) => HarnessOwner | undefined {
  const { data } = useQuery({
    queryKey: harnessLibraryKeys.project(project.id),
    queryFn: ({ signal }) => harnessLibraryApi.project(project.id, { signal }),
    enabled: project.repo !== null,
    staleTime: 60_000,
    retry: false,
  });
  if (!data?.lock) return () => undefined;
  const owners = ownersByPath(data.applications);
  const root = repositoryRoot(project);
  return (path) => {
    const relative = relativeTo(root, path);
    return relative === null ? undefined : owners.get(relative);
  };
}
