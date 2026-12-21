/**
 * Shared projects over the mesh (docs/mesh-shared-projects.md, docs/mesh-shared-memory.md,
 * docs/mesh-coordination.md, docs/mesh-trackers.md): sharing, members and invites, the intake, the
 * approval rule, the board's live claims and presence, the wake policy and tracker sync ownership.
 *
 * Every route is the person's and this Claudio's own, so every call goes to the hub (`HUB_API`) as
 * the Me page's do. While the mesh does not run they answer `503 mesh-unavailable`, which the hooks
 * do not retry: the screens read `isEnrolled(useMeshStatus())` first and stay quiet until then.
 *
 * Every query is keyed under `'sharing'`; `mesh.project` marks them stale (lib/events.ts), and
 * `mesh.channel` the project's channel (docs/mesh-channel.md).
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type {
  InviteToSharedProjectRequest,
  JoinSharedProjectRequest,
  JoinSharedProjectResult,
  MeshClaimsView,
  MeshInboxMessage,
  MeshInboxWaiting,
  MeshOutboxMessage,
  MeshPresenceView,
  MeshWakePolicy,
  PostSharedProjectChannelRequest,
  SetSharedProjectApprovalRequest,
  SetSharedProjectChannelReactionRequest,
  ShareProjectRequest,
  SharedProject,
  SharedProjectApproval,
  SharedProjectChannelFilter,
  SharedProjectChannelPage,
  SharedProjectChannelPosted,
  SharedProjectChannelReactionResult,
  SharedProjectChannelSeen,
  SharedProjectChannelThread,
  SharedProjectGivenRole,
  SharedProjectIntake,
  SharedProjectInvite,
  SharedProjectInvites,
  SharedProjectLive,
  SharedProjectMessagesPage,
  SharedProjectTicket,
  SharedProjectView,
  SharedTrackerSync,
  UpdateMeshWakePolicyRequest,
  UpdatePersonIntakeRequest,
  UpdateSharedIntakePolicyRequest,
} from '@claudio/shared';
import { HUB_API } from '@claudio/ui/lib/server-scope';
import { enc, requestAt, type ReadOptions } from '../../api';

const hub = <T>(path: string, init: Parameters<typeof requestAt>[2] = {}) => requestAt<T>(HUB_API, path, init);
const project = (id: string) => `/projects/${enc(id)}/sharing`;

export const sharingApi = {
  list: (o: ReadOptions = {}) => hub<SharedProject[]>('/shared-projects', o),
  inspect: (ticket: string) => hub<SharedProjectTicket>('/shared-projects/inspect', { method: 'POST', body: { ticket } }),
  join: (body: JoinSharedProjectRequest) => hub<JoinSharedProjectResult>('/shared-projects/join', { method: 'POST', body }),

  view: (id: string, o: ReadOptions = {}) => hub<SharedProjectView>(project(id), o),
  share: (id: string, body: ShareProjectRequest = {}) => hub<SharedProject>(project(id), { method: 'POST', body }),
  leave: (id: string) => hub<SharedProjectView>(project(id), { method: 'DELETE' }),

  invite: (id: string, body: InviteToSharedProjectRequest) => hub<SharedProjectInvite>(`${project(id)}/invites`, { method: 'POST', body }),
  invites: (id: string, o: ReadOptions = {}) => hub<SharedProjectInvites>(`${project(id)}/invites`, o),
  revokeInvite: (id: string, person: string) => hub<SharedProject>(`${project(id)}/invites/${enc(person)}`, { method: 'DELETE' }),
  setRole: (id: string, person: string, role: SharedProjectGivenRole) => hub<SharedProject>(`${project(id)}/members/${enc(person)}`, { method: 'PATCH', body: { role } }),
  removeMember: (id: string, person: string) => hub<SharedProject>(`${project(id)}/members/${enc(person)}`, { method: 'DELETE' }),

  intake: (id: string, o: ReadOptions = {}) => hub<SharedProjectIntake>(`${project(id)}/intake`, o),
  setPolicy: (id: string, body: UpdateSharedIntakePolicyRequest) => hub<SharedProjectIntake>(`${project(id)}/intake/policy`, { method: 'PUT', body }),
  setMyIntake: (id: string, body: UpdatePersonIntakeRequest) => hub<SharedProjectIntake>(`${project(id)}/intake/mine`, { method: 'PUT', body }),

  approval: (id: string, o: ReadOptions = {}) => hub<SharedProjectApproval>(`${project(id)}/approval`, o),
  setApproval: (id: string, body: SetSharedProjectApprovalRequest) => hub<SharedProjectApproval>(`${project(id)}/approval`, { method: 'PUT', body }),

  live: (id: string, o: ReadOptions = {}) => hub<SharedProjectLive>(`${project(id)}/live`, o),
  messages: (id: string, o: ReadOptions = {}) => hub<SharedProjectMessagesPage>(`${project(id)}/messages`, o),
  wake: (id: string, o: ReadOptions = {}) => hub<MeshWakePolicy>(`${project(id)}/wake`, o),
  setWake: (id: string, body: UpdateMeshWakePolicyRequest) => hub<MeshWakePolicy>(`${project(id)}/wake`, { method: 'PUT', body }),

  trackers: (id: string, o: ReadOptions = {}) => hub<SharedTrackerSync>(`${project(id)}/trackers`, o),

  channel: (id: string, query: { filter?: SharedProjectChannelFilter; cursor?: string; limit?: number } = {}, o: ReadOptions = {}) => {
    const params = new URLSearchParams();
    if (query.filter && query.filter !== 'all') params.set('filter', query.filter);
    if (query.cursor) params.set('cursor', query.cursor);
    if (query.limit) params.set('limit', String(query.limit));
    const search = params.toString();
    return hub<SharedProjectChannelPage>(`${project(id)}/channel${search ? `?${search}` : ''}`, o);
  },
  channelThread: (id: string, op: string, o: ReadOptions = {}) => hub<SharedProjectChannelThread>(`${project(id)}/channel/${enc(op)}`, o),
  channelPost: (id: string, body: PostSharedProjectChannelRequest) => hub<SharedProjectChannelPosted>(`${project(id)}/channel`, { method: 'POST', body }),
  channelReact: (id: string, op: string, body: SetSharedProjectChannelReactionRequest) =>
    hub<SharedProjectChannelReactionResult>(`${project(id)}/channel/${enc(op)}/reactions`, { method: 'PUT', body }),
  channelSeen: (id: string, op: string) => hub<SharedProjectChannelSeen>(`${project(id)}/channel/seen`, { method: 'PUT', body: { op } }),
  takeTrackerSync: (id: string) => hub<SharedTrackerSync>(`${project(id)}/trackers/owner`, { method: 'POST' }),

  chatClaims: (chatId: string, o: ReadOptions = {}) => hub<MeshClaimsView>(`/chats/${enc(chatId)}/mesh/claims`, o),
  chatPresence: (chatId: string, o: ReadOptions = {}) => hub<MeshPresenceView>(`/chats/${enc(chatId)}/mesh/presence`, o),
  chatInbox: (chatId: string, o: ReadOptions = {}) => hub<MeshInboxMessage[]>(`/chats/${enc(chatId)}/mesh/inbox`, o),
  /** What the chat sent to other agents and people, newest first, with where each stands */
  chatOutbox: (chatId: string, o: ReadOptions = {}) => hub<MeshOutboxMessage[]>(`/chats/${enc(chatId)}/mesh/outbox`, o),
  /** Every chat with messages waiting for its wake policy; empty, never 503, while the mesh is off */
  inboxWaiting: (o: ReadOptions = {}) => hub<MeshInboxWaiting>('/mesh/inbox/waiting', o),
};

export const sharingKeys = {
  all: ['sharing'] as const,
  list: ['sharing', 'list'] as const,
  project: (id: string) => ['sharing', 'project', id] as const,
  view: (id: string) => ['sharing', 'project', id, 'view'] as const,
  invites: (id: string) => ['sharing', 'project', id, 'invites'] as const,
  intake: (id: string) => ['sharing', 'project', id, 'intake'] as const,
  approval: (id: string) => ['sharing', 'project', id, 'approval'] as const,
  live: (id: string) => ['sharing', 'project', id, 'live'] as const,
  wake: (id: string) => ['sharing', 'project', id, 'wake'] as const,
  trackers: (id: string) => ['sharing', 'project', id, 'trackers'] as const,
  /** Everything the channel reads: `mesh.channel` refreshes it whole */
  channel: (id: string) => ['sharing', 'project', id, 'channel'] as const,
  channelPages: (id: string, filter: SharedProjectChannelFilter) => ['sharing', 'project', id, 'channel', 'pages', filter] as const,
  channelUnread: (id: string) => ['sharing', 'project', id, 'channel', 'unread'] as const,
  channelThread: (id: string, op: string) => ['sharing', 'project', id, 'channel', 'thread', op] as const,
  chat: (chatId: string) => ['sharing', 'chat', chatId] as const,
  chatClaims: (chatId: string) => ['sharing', 'chat', chatId, 'claims'] as const,
  chatInbox: (chatId: string) => ['sharing', 'chat', chatId, 'inbox'] as const,
  chatOutbox: (chatId: string) => ['sharing', 'chat', chatId, 'outbox'] as const,
  waiting: ['sharing', 'waiting'] as const,
};

/** The projects shared from or joined on this device; `enabled` once the device is enrolled */
export function useSharedProjects(enabled: boolean) {
  return useQuery({ queryKey: sharingKeys.list, queryFn: ({ signal }) => sharingApi.list({ signal }), enabled, retry: false, staleTime: 30_000 });
}

/** The shared project a local project is, or null; undefined while it loads or the mesh is off */
export function useSharedProject(projectId: string | null, enabled: boolean): SharedProject | null | undefined {
  const list = useSharedProjects(enabled && projectId !== null);
  if (!list.data || projectId === null) return undefined;
  return list.data.find((s) => s.projectId === projectId) ?? null;
}

export function useSharingInvites(projectId: string, enabled: boolean) {
  return useQuery({ queryKey: sharingKeys.invites(projectId), queryFn: ({ signal }) => sharingApi.invites(projectId, { signal }), enabled, retry: false });
}

export function useSharingIntake(projectId: string, enabled: boolean) {
  return useQuery({ queryKey: sharingKeys.intake(projectId), queryFn: ({ signal }) => sharingApi.intake(projectId, { signal }), enabled, retry: false });
}

export function useSharingApproval(projectId: string, enabled: boolean) {
  return useQuery({ queryKey: sharingKeys.approval(projectId), queryFn: ({ signal }) => sharingApi.approval(projectId, { signal }), enabled, retry: false });
}

/** Who works on what now, and which members' devices are reachable: `mesh.project` `live` refreshes it */
export function useSharingLive(projectId: string, enabled: boolean) {
  return useQuery({ queryKey: sharingKeys.live(projectId), queryFn: ({ signal }) => sharingApi.live(projectId, { signal }), enabled, retry: false });
}

export function useWakePolicy(projectId: string, enabled: boolean) {
  return useQuery({ queryKey: sharingKeys.wake(projectId), queryFn: ({ signal }) => sharingApi.wake(projectId, { signal }), enabled, retry: false });
}

export function useTrackerSync(projectId: string, enabled: boolean) {
  return useQuery({ queryKey: sharingKeys.trackers(projectId), queryFn: ({ signal }) => sharingApi.trackers(projectId, { signal }), enabled, retry: false });
}

export function useChatClaims(chatId: string, enabled: boolean) {
  return useQuery({ queryKey: sharingKeys.chatClaims(chatId), queryFn: ({ signal }) => sharingApi.chatClaims(chatId, { signal }), enabled, retry: false });
}

export function useChatInbox(chatId: string, enabled: boolean) {
  return useQuery({ queryKey: sharingKeys.chatInbox(chatId), queryFn: ({ signal }) => sharingApi.chatInbox(chatId, { signal }), enabled, retry: false });
}

/** What a chat sent and where each message stands: `mesh.inbox` and `mesh.project` refresh it */
export function useChatOutbox(chatId: string, enabled: boolean) {
  return useQuery({ queryKey: sharingKeys.chatOutbox(chatId), queryFn: ({ signal }) => sharingApi.chatOutbox(chatId, { signal }), enabled, retry: false });
}

/** The chats with messages from other agents waiting ("2 esperan"): `mesh.inbox` refreshes it */
export function useInboxWaiting(enabled: boolean) {
  return useQuery({ queryKey: sharingKeys.waiting, queryFn: ({ signal }) => sharingApi.inboxWaiting({ signal }), enabled, retry: false, staleTime: 30_000 });
}

/** How many entries a page of the channel holds */
export const CHANNEL_PAGE = 50;

/**
 * The channel, newest first, a page at a time: `fetchNextPage` loads older entries. `mesh.channel`
 * refreshes every page loaded, each from the one before it, so a live post leaves no gap. A visit
 * always asks again, however recent the cache: where it opens depends on what is unread now.
 */
export function useChannelPages(projectId: string, filter: SharedProjectChannelFilter, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: sharingKeys.channelPages(projectId, filter),
    queryFn: ({ signal, pageParam }) => sharingApi.channel(projectId, { filter, limit: CHANNEL_PAGE, ...(pageParam ? { cursor: pageParam } : {}) }, { signal }),
    initialPageParam: '',
    getNextPageParam: (last: SharedProjectChannelPage) => last.nextCursor ?? undefined,
    enabled,
    refetchOnMount: 'always',
    retry: false,
  });
}

/**
 * The figure on the Canal tab: posts and replies by others since this person's read position. One
 * entry is asked for, since only the count is read. Its first read sets the position where the
 * channel ends (the first look marks nothing as new).
 */
export function useChannelUnread(projectId: string, enabled: boolean) {
  return useQuery({
    queryKey: sharingKeys.channelUnread(projectId),
    queryFn: ({ signal }) => sharingApi.channel(projectId, { limit: 1 }, { signal }),
    select: (page) => page.unread,
    enabled,
    retry: false,
    staleTime: 30_000,
  });
}

/** A thread: its root and its replies, oldest first */
export function useChannelThread(projectId: string, op: string | null, enabled: boolean) {
  return useQuery({
    queryKey: sharingKeys.channelThread(projectId, op ?? ''),
    queryFn: ({ signal }) => sharingApi.channelThread(projectId, op ?? '', { signal }),
    enabled: enabled && op !== null,
    retry: false,
    // Each opening asks again: what is new in it is said from this answer, never from an earlier visit's
    refetchOnMount: 'always',
  });
}
