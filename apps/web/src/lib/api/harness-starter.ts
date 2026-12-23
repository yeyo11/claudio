/**
 * What the New project wizard asks of the harness routes (docs/harnesses.md, "A project from a
 * starter"): the starter's command before anything runs, the staged `new-from-starter` call, and the
 * harnesses that fit a directory that is not a project yet. The libraries and a harness's detail are
 * the library client's.
 */
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import type { HarnessApplication, HarnessDetail, HarnessSummary, NewFromStarterRequest, NewFromStarterResult, RepositoryHarnesses } from '@claudio/shared';
import { request, type ReadOptions } from '../../api';
import { distinctApplications, groupChecks, type AppliedCheck } from '../../pages/home/harness/checks';
import { harnessParts } from '../../pages/projects/starter';
import { harnessLibraryApi, harnessLibraryKeys, useHarnessCatalog } from './harness-library';

/** The starter's command may run for minutes (it fetches a framework), and the apply is planned after it */
const STARTER_MS = 6 * 60_000;

export const starterApi = {
  run: (body: NewFromStarterRequest) => request<NewFromStarterResult>('/projects/new-from-starter', { method: 'POST', body, timeoutMs: STARTER_MS }),
  detect: (path: string, o: ReadOptions = {}) => request<RepositoryHarnesses>(`/harnesses/detect?${new URLSearchParams({ path }).toString()}`, o),
};

/**
 * The starter's command for this path, with its hash. Nothing has run: without an accepted consent
 * the server answers the `create` stage and stops there, so this reads like a query. The hash
 * follows the name and the answers, so a consent given to another command is never reused.
 */
export function useStarterPreview(body: NewFromStarterRequest | null) {
  return useQuery({
    queryKey: ['harness-starter', 'preview', body] as const,
    queryFn: async () => {
      if (!body) throw new Error('no starter to preview');
      return starterApi.run(body);
    },
    enabled: body !== null,
    staleTime: Infinity,
    gcTime: 30_000,
    // The command of the name before this one stays on screen, dimmed, until the new one arrives
    placeholderData: keepPreviousData,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export interface StarterOption {
  summary: HarnessSummary;
  detail: HarnessDetail;
}

/**
 * The harnesses that can start a project. The catalogue does not say which have a starter, only a
 * harness's own page does, so each offered one is read (the library is already on disk, and a
 * minute of cache keeps the picker from asking again).
 */
export function useStarterOptions(enabled: boolean): { options: StarterOption[]; loading: boolean } {
  const catalog = useHarnessCatalog();
  const offered = enabled ? (catalog.data?.harnesses ?? []).filter((h) => h.latest !== null) : [];
  const details = useQueries({
    queries: offered.map((h) => ({
      queryKey: harnessLibraryKeys.detail(h.namespace, h.name, undefined),
      queryFn: ({ signal }: { signal: AbortSignal }) => harnessLibraryApi.detail(h.namespace, h.name, undefined, { signal }),
      staleTime: 60_000,
      retry: false,
    })),
  });
  const options: StarterOption[] = [];
  offered.forEach((summary, i) => {
    const detail = details[i]?.data;
    if (detail?.starter) options.push({ summary, detail });
  });
  return { options, loading: enabled && (catalog.isPending || details.some((d) => d.isPending)) };
}

/**
 * What detection finds in a directory the person typed, for the summary's suggestion. It is read
 * only when asked for (a template that suggests, a directory that is a repository), and a
 * failure leaves the summary without the line rather than the wizard with an error.
 */
export function useRepositoryHarnesses(path: string, enabled: boolean) {
  return useQuery({
    queryKey: ['harness-starter', 'detect', path] as const,
    queryFn: ({ signal }) => starterApi.detect(path, { signal }),
    enabled: enabled && path !== '',
    staleTime: 60_000,
    retry: false,
  });
}

/**
 * The checks the harnesses applied to a project set up, read from each harness's page at the version
 * applied: the lock holds no commands. A harness whose page cannot be read adds none, so the list
 * is what could be read and never an error for the tab.
 */
export function useAppliedChecks(applications: readonly HarnessApplication[]): { checks: AppliedCheck[]; loading: boolean } {
  const distinct = distinctApplications(applications);
  const details = useQueries({
    queries: distinct.map((app) => {
      const { namespace, name } = harnessParts(app.harness);
      return {
        queryKey: harnessLibraryKeys.detail(namespace, name, app.version),
        queryFn: ({ signal }: { signal: AbortSignal }) => harnessLibraryApi.detail(namespace, name, app.version, { signal }),
        staleTime: 60_000,
        retry: false,
      };
    }),
  });
  const found = distinct.map((app, i) => ({ harness: app.harness, commands: (details[i]?.data?.checks ?? []).filter((c) => c.part === app.part).map((c) => c.command) }));
  return { checks: groupChecks(found), loading: details.some((d) => d.isPending) };
}
