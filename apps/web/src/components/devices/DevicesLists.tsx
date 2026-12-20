import type { ChatSummary, MyDeviceListStatus, OrchestrationSummary } from '@claudio/shared';
import { displayTitle } from '@claudio/chat-ui/lib/chat-model';
import { chatBusy } from '@claudio/chat-ui/lib/liveness';
import { RefreshCw, TriangleAlert, WifiOff, CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { FullText } from '@claudio/ui/components/FullText';
import { ICON_SM } from '@claudio/ui/components/icons';
import { ProgressBar } from '@claudio/ui/components/ProgressBar';
import { Spinner } from '@claudio/ui/components/Spinner';
import { Card, Empty, ErrorBox, Segmented, Skeleton } from '@claudio/ui/components/ui';
import { formatDateTime, timeAgo } from '@claudio/ui/lib/format';
import { useDevicesChats, useDevicesOrchestrations } from '../../lib/api/devices';
import { useMyDevices } from '../../lib/api/me';
import { badOutcome, chatStateWord } from '../../lib/chat-state-word';
import { codeKey, deviceHref, knownCode, missingDevices } from '../../lib/devices-model';
import { useMinute } from '../../lib/minute';
import { orchestrationProgress } from '../../lib/orchestration-steps';
import { BoardStatusBadge } from '../OrchestrationBoard';
import { openUpdateAll } from './update-store';
import { MyDeviceMark } from './MyDeviceMark';

/** "Este dispositivo · Todos mis dispositivos", above the list it chooses */
export function DevicesChoice({ all, onChange }: { all: boolean; onChange: (all: boolean) => void }) {
  const { t } = useTranslation('devices');
  return (
    <Segmented<'this' | 'all'>
      className="devices-choice"
      label={t('lists.scopeLabel')}
      value={all ? 'all' : 'this'}
      onChange={(value) => onChange(value === 'all')}
      options={[
        { value: 'this', label: t('lists.this') },
        { value: 'all', label: t('lists.all') },
      ]}
    />
  );
}

/** The device a row belongs to, as a mark and its name; a narrow list shows the mark and leaves the name to a screen reader */
function RowDevice({ device, name, self }: { device: string; name: string; self: boolean }) {
  return (
    <span className="drow-device">
      <MyDeviceMark device={device} name={name} size={20} />
      <FullText className="drow-device-name ellipsis">{name}</FullText>
    </span>
  );
}

/** A row that opens its record: on this device inside the app, on another one under its scope with a full load */
function RowLink({ self, href, className, children }: { self: boolean; href: string; className: string; children: ReactNode }) {
  return self ? (
    <Link to={href} className={className}>
      {children}
    </Link>
  ) : (
    <a href={href} className={className}>
      {children}
    </a>
  );
}

/**
 * One line per device the view could not read (decision 3.3 A): off with when it was seen, out of
 * range with Update when updating this device would help, or the reason it did not answer.
 */
export function MissingDevices({ devices, lastSeen }: { devices: readonly MyDeviceListStatus[]; lastSeen: ReadonlyMap<string, number | null> }) {
  const { t } = useTranslation('devices');
  const missing = missingDevices(devices);
  if (missing.length === 0) return null;
  const name = <span className="drow-missing-name" />;
  return (
    <ul className="drow-missing list-plain" data-testid="devices-missing">
      {missing.map((device) => {
        const seen = lastSeen.get(device.device) ?? null;
        const Icon = device.status === 'off' ? WifiOff : device.status === 'version-mismatch' ? TriangleAlert : CircleAlert;
        const code = knownCode(device.error?.code);
        let text: ReactNode;
        if (device.status === 'off') {
          text = <Trans t={t} i18nKey={seen ? 'lists.missingOffSeen' : 'lists.missingOff'} values={{ name: device.name, when: seen ? timeAgo(seen) : '' }} components={{ name }} />;
        } else if (device.status === 'version-mismatch') {
          text = <Trans t={t} i18nKey={device.update === 'this' ? 'lists.missingThisOld' : 'lists.missingDeviceOld'} values={{ name: device.name }} components={{ name }} />;
        } else if (code) {
          text = <Trans t={t} i18nKey="lists.missingError" values={{ name: device.name, reason: t(`codes.${codeKey(code)}`) }} components={{ name }} />;
        } else {
          text = <Trans t={t} i18nKey="lists.missingErrorPlain" values={{ name: device.name }} components={{ name }} />;
        }
        return (
          <li key={device.device} className={`drow-missing-line is-${device.status}`} data-testid="devices-missing-line" data-device={device.device} data-status={device.status}>
            <MyDeviceMark device={device.device} name={device.name} size={20} />
            <span className={`drow-missing-text ${device.status === 'version-mismatch' ? 'tone-warn' : 'muted'}`}>
              <Icon {...ICON_SM} aria-hidden />
              <span>{text}</span>
            </span>
            {device.status === 'version-mismatch' && device.update === 'this' && (
              <button type="button" className="btn btn-small btn-ghost" onClick={openUpdateAll}>
                {t('lists.update')}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Ago({ at }: { at: string | number | null }) {
  useMinute();
  return <>{timeAgo(at)}</>;
}

function ChatStateMark({ chat }: { chat: ChatSummary }) {
  if (chatBusy(chat)) return <Spinner className="crow-spinner" />;
  const tone = chat.state === 'waiting' ? 'dot-idle' : badOutcome(chat) ? 'dot-bad' : 'crow-dot-rest';
  return <span className={`dot ${tone}`} aria-hidden />;
}

/** One chat of one of the person's devices: its state, title and project, its device, and how long ago */
function DeviceChatRow({ chat, device, name, self }: { chat: ChatSummary; device: string; name: string; self: boolean }) {
  const { t } = useTranslation(['devices', 'common', 'chats']);
  const working = chatBusy(chat);
  const state = chatStateWord(chat);
  const href = deviceHref({ device, self }, `/chats/${chat.id}`);
  return (
    <li className={`drow ${working ? 'live-rail' : ''}`.trim()} data-testid="devices-chat" data-device={device} data-id={chat.id}>
      <RowLink self={self} href={href} className="drow-link">
        <span className="drow-mark">
          <ChatStateMark chat={chat} />
        </span>
        <span className="drow-main">
          <FullText className="drow-title">{displayTitle(chat)}</FullText>
          <span className="drow-sub">
            {state && <span className={`crow-word is-${state.tone}`}>{state.word}</span>}
            <FullText className="drow-place ellipsis">{chat.project?.name ?? t('chats:list.noProject')}</FullText>
          </span>
        </span>
        <RowDevice device={device} name={name} self={self} />
        <time className={`drow-time ${working ? 'is-live' : ''}`.trim()} dateTime={chat.updatedAt ?? undefined}>
          <span className="sr-only">{formatDateTime(chat.updatedAt)}</span>
          <span aria-hidden>{working ? t('common:time.now') : <Ago at={chat.updatedAt} />}</span>
        </time>
      </RowLink>
    </li>
  );
}

/** One orchestration of one of the person's devices: its status, name and progress, its device, and when */
function DeviceOrchestrationRow({ orch, device, name, self }: { orch: OrchestrationSummary; device: string; name: string; self: boolean }) {
  const { t } = useTranslation(['devices', 'orchestration']);
  const running = orch.status === 'running';
  const href = deviceHref({ device, self }, `/orchestration/${orch.id}`);
  return (
    <li className={`drow ${running ? 'live-rail' : ''}`.trim()} data-testid="devices-orchestration" data-device={device} data-id={orch.id}>
      <RowLink self={self} href={href} className="drow-link">
        <span className="drow-main">
          <FullText className="drow-title">{orch.name}</FullText>
          <span className="drow-sub">
            <BoardStatusBadge status={orch.status} />
            <ProgressBar variant="segments" counts={orchestrationProgress(orch.tasks)} unit={t('orchestration:board.tasksUnit')} className="drow-progress" />
          </span>
        </span>
        <RowDevice device={device} name={name} self={self} />
        <time className="drow-time" dateTime={orch.createdAt}>
          <span className="sr-only">{formatDateTime(orch.createdAt)}</span>
          <span aria-hidden>
            <Ago at={orch.createdAt} />
          </span>
        </time>
      </RowLink>
    </li>
  );
}

/** The column heads, which a screen reader does not need: each cell says what it is */
function Columns({ first, marked = false }: { first: string; marked?: boolean }) {
  const { t } = useTranslation('devices');
  return (
    <div className="drow-cols" aria-hidden>
      {marked && <span />}
      <span>{first}</span>
      <span>{t('lists.device')}</span>
      <span className="is-end">{t('lists.activity')}</span>
    </div>
  );
}

/** The list's state while devices answer, at most 5 s each: one skeleton, never rows shifting in */
function Waiting() {
  return (
    <Card>
      <Skeleton rows={6} height={20} />
    </Card>
  );
}

/** The devices' names and last sightings, which the views do not carry */
function useDeviceFacts() {
  const devices = useMyDevices(true);
  const names = new Map((devices.data ?? []).map((device) => [device.device, device.name]));
  const lastSeen = new Map((devices.data ?? []).map((device) => [device.device, device.lastSeenMs]));
  const self = (devices.data ?? []).find((device) => device.self)?.device ?? null;
  return { names, lastSeen, self };
}

/** Refresh: the views have no live event, so the person may ask again (and they refresh on their own) */
function RefreshButton({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  const { t } = useTranslation('devices');
  return (
    <button type="button" className="btn btn-small btn-ghost drow-refresh" onClick={onClick} disabled={busy} data-testid="devices-refresh">
      <RefreshCw {...ICON_SM} aria-hidden /> {t('lists.refresh')}
    </button>
  );
}

/** The chats of every device that is on, mixed by time with each row's device (decisions 3.2 A, 3.3 A) */
export function AllDevicesChats() {
  const { t } = useTranslation('devices');
  const view = useDevicesChats(true);
  const { names, lastSeen } = useDeviceFacts();
  if (view.isPending) return <Waiting />;
  if (view.error) return <ErrorBox error={view.error} title={t('lists.failed')} />;
  const { devices } = view.data;
  // A working chat's time reads "now", and its last write may be old: newest first puts it first
  const items = [...view.data.items].sort((a, b) => Number(chatBusy(b.chat)) - Number(chatBusy(a.chat)));
  const answered = devices.filter((device) => device.status === 'ok').length;
  return (
    <div className="stack drow-view" data-testid="devices-chats">
      <div className="drow-summary small muted">
        <span role="status">{t('lists.summary', { chats: t('lists.chats', { count: items.length }), devices: t('lists.devices', { count: answered }) })}</span>
        <RefreshButton busy={view.isFetching} onClick={() => void view.refetch()} />
      </div>
      {items.length === 0 ? (
        <Card>
          <Empty illustration="chats" size="sm" title={t(answered < devices.length ? 'lists.emptySome' : 'lists.empty')}>
            {t(answered < devices.length ? 'lists.emptySomeBody' : 'lists.emptyBody')}
          </Empty>
          <MissingDevices devices={devices} lastSeen={lastSeen} />
        </Card>
      ) : (
        <div className="card scard drow-list">
          <Columns first={t('lists.chat')} marked />
          <ul className="list-plain">
            {items.map(({ device, chat }) => {
              const self = devices.find((d) => d.device === device)?.self ?? false;
              return <DeviceChatRow key={`${device}:${chat.id}`} chat={chat} device={device} name={names.get(device) ?? devices.find((d) => d.device === device)?.name ?? device.slice(0, 8)} self={self} />;
            })}
          </ul>
          <MissingDevices devices={devices} lastSeen={lastSeen} />
        </div>
      )}
    </div>
  );
}

/** The orchestrations of every device that is on, mixed by time with each row's device */
export function AllDevicesOrchestrations() {
  const { t } = useTranslation('devices');
  const view = useDevicesOrchestrations(true);
  const { names, lastSeen } = useDeviceFacts();
  if (view.isPending) return <Waiting />;
  if (view.error) return <ErrorBox error={view.error} title={t('lists.failed')} />;
  const { items, devices } = view.data;
  const answered = devices.filter((device) => device.status === 'ok').length;
  return (
    <div className="stack drow-view" data-testid="devices-orchestrations">
      <div className="drow-summary small muted">
        <span role="status">{t('lists.summary', { chats: t('lists.orchestrations', { count: items.length }), devices: t('lists.devices', { count: answered }) })}</span>
        <RefreshButton busy={view.isFetching} onClick={() => void view.refetch()} />
      </div>
      {items.length === 0 ? (
        <Card>
          <Empty illustration="orchestrations" size="sm" title={t(answered < devices.length ? 'lists.emptySomeOrchestrations' : 'lists.emptyOrchestrations')}>
            {t(answered < devices.length ? 'lists.emptySomeBody' : 'lists.emptyOrchestrationsBody')}
          </Empty>
          <MissingDevices devices={devices} lastSeen={lastSeen} />
        </Card>
      ) : (
        <div className="card scard drow-list is-orchestrations">
          <Columns first={t('lists.orchestration')} />
          <ul className="list-plain">
            {items.map(({ device, orchestration }) => {
              const self = devices.find((d) => d.device === device)?.self ?? false;
              return <DeviceOrchestrationRow key={`${device}:${orchestration.id}`} orch={orchestration} device={device} name={names.get(device) ?? devices.find((d) => d.device === device)?.name ?? device.slice(0, 8)} self={self} />;
            })}
          </ul>
          <MissingDevices devices={devices} lastSeen={lastSeen} />
        </div>
      )}
    </div>
  );
}
