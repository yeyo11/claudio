import type { ChatSummary, MyDeviceChat, MyDeviceListStatus, MyDeviceOrchestration, OrchestrationSummary } from '@claudio/shared';
import { displayTitle } from '@claudio/chat-ui/lib/chat-model';
import { chatBusy } from '@claudio/chat-ui/lib/liveness';
import { ArrowUpRight, Ban, CircleAlert, EyeOff, Pause, Power, RefreshCw, TriangleAlert, WifiOff } from 'lucide-react';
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
import { continuationHref, copyChatPath, copyOrchestrationPath, readable, staleLine, staleProgress, staleReach, unlistedMissing, type StaleReach } from '../../lib/copies-model';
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
export function MissingDevices({
  devices,
  lastSeen,
  items = [],
}: {
  devices: readonly MyDeviceListStatus[];
  lastSeen: ReadonlyMap<string, number | null>;
  /** What the list shows: a device whose last known rows are in it already says it is off on each of them */
  items?: readonly (MyDeviceChat | MyDeviceOrchestration)[];
}) {
  const { t } = useTranslation('devices');
  const missing = items.length > 0 ? unlistedMissing(devices, items) : missingDevices(devices);
  if (missing.length === 0) return null;
  const name = <span className="drow-missing-name" />;
  return (
    <ul className="drow-missing list-plain" data-testid="devices-missing">
      {missing.map((device) => {
        const seen = lastSeen.get(device.device) ?? device.lastSeenMs ?? null;
        const Icon = device.status === 'off' ? WifiOff : device.status === 'version-mismatch' ? TriangleAlert : device.status === 'revoked' ? Ban : CircleAlert;
        const code = knownCode(device.error?.code);
        let text: ReactNode;
        if (device.status === 'off') {
          text = <Trans t={t} i18nKey={seen ? 'lists.missingOffSeen' : 'lists.missingOff'} values={{ name: device.name, when: seen ? timeAgo(seen) : '' }} components={{ name }} />;
        } else if (device.status === 'revoked') {
          text = <Trans t={t} i18nKey="copies.list.missingRevoked" values={{ name: device.name }} components={{ name }} />;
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

/** "Off · seen 2 h ago", "Not answering · seen 5 min ago" or "Revoked": the device of a row it no longer answers for */
function ReachWords({ reach, seen }: { reach: StaleReach; seen: number | null }) {
  const { t } = useTranslation('devices');
  useMinute();
  if (reach === 'revoked') return <>{t('copies.list.revoked')}</>;
  const key = reach === 'off' ? 'off' : 'notAnswering';
  return <>{seen ? t(`copies.list.${key}Seen`, { when: timeAgo(seen) }) : t(`copies.list.${key}`)}</>;
}

/**
 * The device column of a row from this device's rows (1 A): its mark and name, and under them why it
 * did not answer, in the quiet tone with the power glyph. Nothing here is live: no hue, nothing moves.
 */
function StaleDevice({ device, name, reach, seen }: { device: string; name: string; reach: StaleReach; seen: number | null }) {
  return (
    <span className="drow-device-stack">
      <span className="drow-device">
        <MyDeviceMark device={device} name={name} size={20} className={reach === 'revoked' ? 'is-revoked' : undefined} />
        <FullText className="drow-device-name ellipsis">{name}</FullText>
      </span>
      <span className="drow-reach">
        {reach === 'revoked' ? <Ban {...ICON_SM} aria-hidden /> : <Power {...ICON_SM} aria-hidden />}
        <span>
          <ReachWords reach={reach} seen={seen} />
        </span>
      </span>
    </span>
  );
}

/** What a narrow list says in place of the device column: "PC-Rati · Off · seen 2 h ago", on a line of its own */
function StaleDeviceLine({ name, reach, seen }: { name: string; reach: StaleReach; seen: number | null }) {
  return (
    <FullText className="drow-stale-device">
      {name} · <ReachWords reach={reach} seen={seen} />
    </FullText>
  );
}

/** The second line of an off device's chat: where it was continued, that it cannot be opened here, what it was doing, or its place */
function StaleChatLine({ item, self, names }: { item: MyDeviceChat; self: string | null; names: ReadonlyMap<string, string> }) {
  const { t } = useTranslation(['devices', 'chats']);
  useMinute();
  const line = staleLine(item);
  switch (line.kind) {
    case 'continued': {
      const name = names.get(line.on.device) ?? line.on.name;
      const when = timeAgo(line.on.at);
      return (
        <>
          <span className="drow-word">
            <ArrowUpRight {...ICON_SM} aria-hidden />
            <FullText className="ellipsis">{line.count > 1 ? t('copies.list.continuedTimes', { n: line.count, name, when }) : t('copies.list.continued', { name, when })}</FullText>
          </span>
          {/* Above the row's own link, so it opens the continuation and not the copy */}
          <a href={continuationHref(line.on, self)} className="drow-inline-link" aria-label={t('copies.list.openContinuation', { name })} data-testid="devices-continued-open">
            {t('copies.list.open')}
          </a>
        </>
      );
    }
    case 'no-copy':
      return (
        <span className="drow-word">
          <EyeOff {...ICON_SM} aria-hidden />
          <FullText className="ellipsis">{t('copies.list.noCopy')}</FullText>
        </span>
      );
    case 'was-working':
    case 'was-waiting':
      return (
        <span className="drow-word">
          <Pause {...ICON_SM} aria-hidden />
          <FullText className="ellipsis">{t(line.kind === 'was-working' ? 'copies.list.wasWorking' : 'copies.list.wasWaiting')}</FullText>
        </span>
      );
    default:
      return <FullText className="drow-place ellipsis">{item.chat.project?.name ?? t('chats:list.noProject')}</FullText>;
  }
}

/**
 * A chat of a device that is off, from this device's rows (1 A): in its place by time, in the quiet
 * text tone (never by opacity), the power glyph instead of the state dot, and the copy on this device
 * as what it opens. A row with no copy here opens nothing.
 */
function StaleChatRow({ item, name, reach, seen, self, names }: { item: MyDeviceChat; name: string; reach: StaleReach; seen: number | null; self: string | null; names: ReadonlyMap<string, string> }) {
  const { chat, device } = item;
  const openable = item.lastKnown ? readable(item.lastKnown.copy.state) : false;
  const title = <FullText className="drow-title">{displayTitle(chat)}</FullText>;
  return (
    <li className="drow is-stale" data-testid="devices-chat" data-device={device} data-id={chat.id} data-stale={reach}>
      <div className="drow-link">
        <span className="drow-mark">{reach === 'revoked' ? <Ban {...ICON_SM} aria-hidden /> : <Power {...ICON_SM} aria-hidden />}</span>
        <span className="drow-main">
          {openable ? (
            <Link to={copyChatPath(device, chat.id)} className="drow-cover">
              {title}
            </Link>
          ) : (
            title
          )}
          <span className="drow-sub">
            <StaleChatLine item={item} self={self} names={names} />
          </span>
          <StaleDeviceLine name={name} reach={reach} seen={seen} />
        </span>
        <StaleDevice device={device} name={name} reach={reach} seen={seen} />
        <time className="drow-time" dateTime={chat.updatedAt ?? undefined}>
          <span className="sr-only">{formatDateTime(chat.updatedAt)}</span>
          <span aria-hidden>
            <Ago at={chat.updatedAt} />
          </span>
        </time>
      </div>
    </li>
  );
}

/**
 * An orchestration of a device that is off: its board as last seen opens here, read only. A graph
 * that was running says so in words, with no spinner: nothing on it runs now that anyone can see.
 */
function StaleOrchestrationRow({ item, name, reach, seen }: { item: MyDeviceOrchestration; name: string; reach: StaleReach; seen: number | null }) {
  const { t } = useTranslation(['devices', 'orchestration']);
  const { orchestration: orch, device } = item;
  const status = item.lastKnown?.state ?? orch.status;
  return (
    <li className="drow is-stale" data-testid="devices-orchestration" data-device={device} data-id={orch.id} data-stale={reach}>
      <div className="drow-link">
        <span className="drow-main">
          <Link to={copyOrchestrationPath(device, orch.id)} className="drow-cover">
            <FullText className="drow-title">{orch.name}</FullText>
          </Link>
          <span className="drow-sub">
            {status === 'running' ? (
              <span className="drow-word">
                <Pause {...ICON_SM} aria-hidden />
                <FullText className="ellipsis">{t('copies.list.wasRunning')}</FullText>
              </span>
            ) : (
              <BoardStatusBadge status={status} />
            )}
            <ProgressBar variant="segments" counts={staleProgress(orchestrationProgress(orch.tasks))} unit={t('orchestration:board.tasksUnit')} className="drow-progress" />
          </span>
          <StaleDeviceLine name={name} reach={reach} seen={seen} />
        </span>
        <StaleDevice device={device} name={name} reach={reach} seen={seen} />
        <time className="drow-time" dateTime={orch.createdAt}>
          <span className="sr-only">{formatDateTime(orch.createdAt)}</span>
          <span aria-hidden>
            <Ago at={orch.createdAt} />
          </span>
        </time>
      </div>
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
  const { names, lastSeen, self: selfId } = useDeviceFacts();
  if (view.isPending) return <Waiting />;
  if (view.error) return <ErrorBox error={view.error} title={t('lists.failed')} />;
  const { devices } = view.data;
  // A working chat's time reads "now", and its last write may be old: newest first puts it first
  const items = [...view.data.items].sort((a, b) => Number(chatBusy(b.chat)) - Number(chatBusy(a.chat)));
  // A device off whose last known rows are listed counts with the ones that answered: its chats are here
  const shown = new Set(items.filter((item) => item.lastKnown).map((item) => item.device));
  const answered = devices.filter((device) => device.status === 'ok' || shown.has(device.device)).length;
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
            {items.map((item) => {
              const { device, chat } = item;
              const status = devices.find((d) => d.device === device);
              const name = names.get(device) ?? status?.name ?? device.slice(0, 8);
              if (item.lastKnown) {
                const seen = lastSeen.get(device) ?? status?.lastSeenMs ?? item.lastKnown.seenAtMs;
                return <StaleChatRow key={`${device}:${chat.id}`} item={item} name={name} reach={staleReach(status?.status)} seen={seen} self={selfId} names={names} />;
              }
              return <DeviceChatRow key={`${device}:${chat.id}`} chat={chat} device={device} name={name} self={status?.self ?? false} />;
            })}
          </ul>
          <MissingDevices devices={devices} lastSeen={lastSeen} items={items} />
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
  // A device off whose last known rows are listed counts with the ones that answered: its chats are here
  const shown = new Set(items.filter((item) => item.lastKnown).map((item) => item.device));
  const answered = devices.filter((device) => device.status === 'ok' || shown.has(device.device)).length;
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
            {items.map((item) => {
              const { device, orchestration } = item;
              const status = devices.find((d) => d.device === device);
              const name = names.get(device) ?? status?.name ?? device.slice(0, 8);
              if (item.lastKnown) {
                const seen = lastSeen.get(device) ?? status?.lastSeenMs ?? item.lastKnown.seenAtMs;
                return <StaleOrchestrationRow key={`${device}:${orchestration.id}`} item={item} name={name} reach={staleReach(status?.status)} seen={seen} />;
              }
              return <DeviceOrchestrationRow key={`${device}:${orchestration.id}`} orch={orchestration} device={device} name={name} self={status?.self ?? false} />;
            })}
          </ul>
          <MissingDevices devices={devices} lastSeen={lastSeen} items={items} />
        </div>
      )}
    </div>
  );
}
