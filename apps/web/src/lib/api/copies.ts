/**
 * The chats of my devices that are off (docs/plans/chats-across-devices.md): what this device keeps
 * of the others, read here and continued here. They are the person's routes on this Claudio, so every
 * call goes to the hub (`HUB_API`) whatever the page's scope, as the views across devices do.
 */
import { useQuery } from '@tanstack/react-query';
import type {
  AgentTranscript,
  ChatDetail,
  ChatSummary,
  ContinueDeviceChatRequest,
  DeviceContinuePlan,
  DeviceCopiesView,
  OrchestrationSummary,
  TranscriptSearchResult,
  UpdateDeviceCopiesRequest,
} from '@claudio/shared';
import { HUB_API } from '@claudio/ui/lib/server-scope';
import { enc, requestAt, type ReadOptions } from '../../api';
import { withToken } from '../auth';

const hub = <T>(path: string, init: Parameters<typeof requestAt>[2] = {}) => requestAt<T>(HUB_API, path, init);

const query = (params: Record<string, string | number | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
};

const chatPath = (device: string, chatId: string) => `/me/device-copies/${enc(device)}/chats/${enc(chatId)}`;

export const copiesApi = {
  view: (o: ReadOptions = {}) => hub<DeviceCopiesView>('/me/device-copies', o),
  update: (body: UpdateDeviceCopiesRequest) => hub<DeviceCopiesView>('/me/device-copies', { method: 'PUT', body }),
  forget: (device: string) => hub<{ ok: true }>(`/me/device-copies/${enc(device)}`, { method: 'DELETE' }),
  chat: (device: string, chatId: string, page: { limit?: number; before?: number } = {}, o: ReadOptions = {}) =>
    hub<ChatDetail>(`${chatPath(device, chatId)}${query({ limit: page.limit, before: page.before })}`, o),
  search: (device: string, chatId: string, q: string) => hub<TranscriptSearchResult>(`${chatPath(device, chatId)}/search${query({ q })}`),
  subagent: (device: string, chatId: string, agentId: string, after?: number) =>
    hub<AgentTranscript>(`${chatPath(device, chatId)}/subagents/${enc(agentId)}${query({ after })}`),
  /** An image or a PDF a tool gave back, for an `<img>`: the copy holds the transcript it is in */
  toolMediaUrl: (device: string, chatId: string, toolUseId: string, index: number, agent?: string) =>
    withToken(`${HUB_API}${chatPath(device, chatId)}/media/${enc(toolUseId)}/${index}${query({ agent })}`),
  orchestration: (device: string, id: string, o: ReadOptions = {}) => hub<OrchestrationSummary>(`/me/device-copies/${enc(device)}/orchestrations/${enc(id)}`, o),
  plan: (device: string, chatId: string, o: ReadOptions = {}) => hub<DeviceContinuePlan>(`${chatPath(device, chatId)}/continue`, o),
  continue: (device: string, chatId: string, body: ContinueDeviceChatRequest) => hub<ChatSummary>(`${chatPath(device, chatId)}/continue`, { method: 'POST', body }),
};

export const copiesKeys = {
  view: ['me', 'device-copies'] as const,
  /** Kept apart from the local chats' keys (`['chat', id]`): the events of this device never touch a copy */
  chat: (device: string, chatId: string) => ['device-copy', device, chatId] as const,
  subagent: (device: string, chatId: string, agentId: string) => ['device-copy', device, chatId, 'subagent', agentId] as const,
  orchestration: (device: string, id: string) => ['device-copy-orchestration', device, id] as const,
  plan: (device: string, chatId: string) => ['device-copy', device, chatId, 'plan'] as const,
};

export function useCopiesView(enabled: boolean) {
  return useQuery({ queryKey: copiesKeys.view, queryFn: ({ signal }) => copiesApi.view({ signal }), enabled, retry: false });
}

export function useCopyOrchestration(device: string, id: string) {
  return useQuery({ queryKey: copiesKeys.orchestration(device, id), queryFn: ({ signal }) => copiesApi.orchestration(device, id, { signal }), retry: false });
}

export function useContinuePlan(device: string, chatId: string, enabled: boolean) {
  // Every opening reads it again: the fetch of the branch and the earlier continuations move
  return useQuery({ queryKey: copiesKeys.plan(device, chatId), queryFn: ({ signal }) => copiesApi.plan(device, chatId, { signal }), enabled, retry: false, staleTime: 0, gcTime: 0 });
}

export function useCopySubagent(device: string, chatId: string, agentId: string | null) {
  return useQuery({
    queryKey: copiesKeys.subagent(device, chatId, agentId ?? ''),
    queryFn: () => copiesApi.subagent(device, chatId, agentId ?? ''),
    enabled: agentId !== null,
    retry: false,
  });
}
