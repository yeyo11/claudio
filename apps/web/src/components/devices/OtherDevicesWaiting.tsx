import type { ChatSummary, PermissionDecision, PermissionRequest } from '@claudio/shared';
import { displayTitle } from '@claudio/chat-ui/lib/chat-model';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, X } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { ICON_SM } from '@claudio/ui/components/icons';
import { DeviceMark } from '@claudio/ui/components/marks';
import { useToast } from '@claudio/ui/components/Toast';
import { timeAgo } from '@claudio/ui/lib/format';
import { activeDeviceId } from '@claudio/ui/lib/server-scope';
import { devicesApi, devicesKeys, useDevicesNotifications } from '../../lib/api/devices';
import { isEnrolled, useMeshStatus, useMyDevices } from '../../lib/api/me';
import { deviceHref, hasOtherDevices } from '../../lib/devices-model';

/** One request waiting on another of the person's devices, with what the bell shows of it */
export interface OtherWaiting {
  device: string;
  name: string;
  chat: ChatSummary;
  request: PermissionRequest;
}

/**
 * What waits for the person on their other devices (decision 3.4 A): the bell gathers it beside this
 * device's own notifications, each with its device. This device's part is left out: its own event
 * stream already made those notifications. Read on this device's pages only, while there is another
 * device.
 */
export function useOtherDevicesWaiting(): OtherWaiting[] {
  const here = activeDeviceId() === null;
  const status = useMeshStatus(here);
  const enrolled = here && isEnrolled(status.data);
  const devices = useMyDevices(enrolled);
  const view = useDevicesNotifications(enrolled && hasOtherDevices(devices.data));
  const names = new Map((view.data?.devices ?? []).map((device) => [device.device, device]));
  return (view.data?.items ?? []).flatMap(({ device, chat, requests }) => {
    const known = names.get(device);
    if (!known || known.self) return [];
    return requests.map((request) => ({ device, name: known.name, chat, request }));
  });
}

/** The literal a request is about, when it has one: the command, the path; else the CLI's own words */
function requestDetail(request: PermissionRequest): { text: string; literal: boolean } | null {
  const input = request.input;
  for (const key of ['command', 'file_path', 'path', 'url', 'pattern']) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return { text: value, literal: true };
  }
  return request.description ? { text: request.description, literal: false } : null;
}

/**
 * One request of another device: whose and what, Allow and Deny answered from here through this
 * device's gateway, and Open on <device> to answer it in that chat (decision 3.5, both).
 */
function OtherWaitingItem({ item }: { item: OtherWaiting }) {
  const { t } = useTranslation('devices');
  const toast = useToast();
  const queryClient = useQueryClient();
  const titleId = useId();
  const answer = useMutation({
    mutationFn: (decision: PermissionDecision) => devicesApi.answerOn(item.device, item.chat.id, item.request.id, decision),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: devicesKeys.notifications }),
    onError: (error) => toast.error(t('bell.failed', { name: item.name }), error),
  });
  const detail = requestDetail(item.request);
  // A question or a plan wants more than a yes or a no: only the way to the chat
  const plain = !item.request.requiresUserInteraction;
  return (
    <li className="notif-device-item" data-testid="other-waiting" data-device={item.device} data-request={item.request.id}>
      <div className="notif-device-head">
        <DeviceMark device={item.device} name={item.name} size={28} />
        <span className="notif-text">
          <span className="notif-title" id={titleId}>
            {t('bell.asks', { chat: displayTitle(item.chat), device: item.name, tool: item.request.toolName })}
          </span>
          {/* Whole, never clamped: it is what Allow lets run */}
          {detail && <span className={`notif-device-detail ${detail.literal ? 'mono' : ''}`.trim()}>{detail.text}</span>}
          <span className="notif-meta">{timeAgo(item.request.requestedAt)}</span>
        </span>
      </div>
      <div className="notif-actions" role="group" aria-label={t('bell.answerGroup', { device: item.name })}>
        {plain && (
          <>
            <button type="button" className="btn btn-danger btn-small" aria-describedby={titleId} disabled={answer.isPending} onClick={() => answer.mutate({ behavior: 'deny' })} data-testid="other-waiting-deny">
              <X {...ICON_SM} /> {t('bell.deny')}
            </button>
            <button type="button" className="btn btn-primary btn-small" aria-describedby={titleId} disabled={answer.isPending} onClick={() => answer.mutate({ behavior: 'allow' })} data-testid="other-waiting-allow">
              <Check {...ICON_SM} /> {t('bell.allow')}
            </button>
          </>
        )}
        <a className="btn btn-small btn-ghost" href={deviceHref({ device: item.device, self: false }, `/chats/${item.chat.id}`)} data-testid="other-waiting-open">
          {t('bell.openOn', { name: item.name })}
          <ChevronRight {...ICON_SM} aria-hidden />
        </a>
      </div>
    </li>
  );
}

/** The bell's part for the other devices: nothing while none waits */
export function OtherDevicesWaiting({ items }: { items: readonly OtherWaiting[] }) {
  const { t } = useTranslation('devices');
  if (items.length === 0) return null;
  return (
    <section className="notif-devices" aria-labelledby="notif-devices-title" data-testid="other-devices-waiting">
      <h3 id="notif-devices-title" className="notif-devices-title">
        {t('bell.title')}
      </h3>
      <ul className="notif-list">
        {items.map((item) => (
          <OtherWaitingItem key={`${item.device}:${item.request.id}`} item={item} />
        ))}
      </ul>
    </section>
  );
}
