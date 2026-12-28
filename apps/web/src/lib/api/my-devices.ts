/**
 * The private space between the person's own devices, per repository (docs/my-devices-channel.md): the
 * My devices tab's stream, a thread, the person's post or reply, the read position and Clear. Each
 * call goes to the device the page is on, as every project read does: a project's id is its own
 * device's, so another device's project is read there, through the mesh gateway, which names that
 * device when it cannot be reached. `mesh.my-devices` refreshes what is cached under a project
 * (lib/events.ts).
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { MyDevicesCleared, MyDevicesFilter, MyDevicesPage, MyDevicesPosted, MyDevicesPostRequest, MyDevicesSeen, MyDevicesThread } from '@claudio/shared';
import { ApiRequestError, enc, request, type ReadOptions } from '../../api';

const scoped = <T>(path: string, init: Parameters<typeof request>[1] = {}) => request<T>(path, init);
const space = (id: string) => `/projects/${enc(id)}/my-devices`;

export const myDevicesApi = {
  page: (id: string, query: { filter?: MyDevicesFilter; cursor?: string; limit?: number } = {}, o: ReadOptions = {}) => {
    const params = new URLSearchParams();
    if (query.filter && query.filter !== 'all') params.set('filter', query.filter);
    if (query.cursor) params.set('cursor', query.cursor);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    const search = params.toString();
    return scoped<MyDevicesPage>(`${space(id)}${search ? `?${search}` : ''}`, o);
  },
  thread: (id: string, op: string, o: ReadOptions = {}) => scoped<MyDevicesThread>(`${space(id)}/${enc(op)}`, o),
  post: (id: string, body: MyDevicesPostRequest) => scoped<MyDevicesPosted>(space(id), { method: 'POST', body }),
  seen: (id: string, op: string) => scoped<MyDevicesSeen>(`${space(id)}/seen`, { method: 'PUT', body: { op } }),
  clear: (id: string) => scoped<MyDevicesCleared>(`${space(id)}/clear`, { method: 'POST' }),
};

export const myDevicesKeys = {
  all: ['my-devices'] as const,
  /** Everything the tab reads of one project: `mesh.my-devices` refreshes it whole */
  project: (id: string) => ['my-devices', 'project', id] as const,
  pages: (id: string, filter: MyDevicesFilter) => ['my-devices', 'project', id, 'pages', filter] as const,
  unread: (id: string) => ['my-devices', 'project', id, 'unread'] as const,
  thread: (id: string, op: string) => ['my-devices', 'project', id, 'thread', op] as const,
};

/** How many threads a page of the stream holds */
export const MY_DEVICES_PAGE = 30;

/** Why the space cannot open for this project: no remote to find it by, no other device of the person's yet, or a daemon without the space */
export type MyDevicesUnavailable = 'no-scope' | 'alone' | 'no-space';

export function myDevicesUnavailable(error: unknown): MyDevicesUnavailable | null {
  if (!(error instanceof ApiRequestError)) return null;
  if (error.code === 'my-devices.no-scope') return 'no-scope';
  if (error.code === 'my-devices.alone') return 'alone';
  if (error.code === 'my-devices.no-space') return 'no-space';
  return null;
}

/**
 * The stream, newest threads first, a page at a time: `fetchNextPage` loads older ones. A visit always
 * asks again, however recent the cache: where it opens depends on what is unread now.
 */
export function useMyDevicesPages(projectId: string, filter: MyDevicesFilter, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: myDevicesKeys.pages(projectId, filter),
    queryFn: ({ signal, pageParam }) => myDevicesApi.page(projectId, { filter, limit: MY_DEVICES_PAGE, ...(pageParam ? { cursor: pageParam } : {}) }, { signal }),
    initialPageParam: '',
    getNextPageParam: (last: MyDevicesPage) => last.nextCursor ?? undefined,
    enabled,
    refetchOnMount: 'always',
    retry: false,
  });
}

/** The figure on the tab: the posts and replies of the person's agents after this device's read position */
export function useMyDevicesUnread(projectId: string, enabled: boolean) {
  return useQuery({
    queryKey: myDevicesKeys.unread(projectId),
    queryFn: ({ signal }) => myDevicesApi.page(projectId, { limit: 1 }, { signal }),
    select: (page) => page.unread,
    enabled,
    retry: false,
    staleTime: 30_000,
  });
}

/** A thread: its root and its replies, oldest first */
export function useMyDevicesThread(projectId: string, op: string | null, enabled: boolean) {
  return useQuery({
    queryKey: myDevicesKeys.thread(projectId, op ?? ''),
    queryFn: ({ signal }) => myDevicesApi.thread(projectId, op ?? '', { signal }),
    enabled: enabled && op !== null,
    retry: false,
    refetchOnMount: 'always',
  });
}
