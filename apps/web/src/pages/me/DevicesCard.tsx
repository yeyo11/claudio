import type { MeshDevice, MeshEnrolRequest, MyDevice } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Pencil, ShieldOff, Trash2, TriangleAlert, WifiOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Collapsible } from '@claudio/ui/components/controls/Collapsible';
import type { MenuEntry } from '@claudio/ui/components/controls/Menu';
import { MoreActions } from '@claudio/ui/components/controls/MoreActions';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { Dialog, useConfirm } from '@claudio/ui/components/Dialog';
import { ICON_SM } from '@claudio/ui/components/icons';
import { DeviceMark, type DeviceKind } from '@claudio/ui/components/marks';
import { useToast } from '@claudio/ui/components/Toast';
import { ErrorBox, Field, Skeleton, Tag } from '@claudio/ui/components/ui';
import { formatDate, formatCountdown, formatNumber, timeAgo } from '@claudio/ui/lib/format';
import { meApi, meKeys } from '../../lib/api/me';
import { fitOf, presenceOf, secondsUntil, splitDevices, type Presence } from '../../lib/me-model';
import { useNow } from './LinkDialog';
import { WaitLabel, waitStates } from './WaitLabel';
import { meErrorWords } from './words';
import { AutoUpdateRow, UpdateAllButton } from '../../components/devices/UpdateAll';

/** This device's kind, the one the page knows: the desktop app on a desktop; the others have not said */
export function selfKind(): DeviceKind {
  return typeof window !== 'undefined' && window.claudioDesktop ? 'desktop' : 'unknown';
}

/** Online with its round trip, off with when it was last seen: the word, its icon and its tone */
export function PresenceWord({ presence }: { presence: Presence }) {
  const { t } = useTranslation('me');
  if (presence.kind === 'offline') {
    return (
      <span className="me-word" data-presence="offline">
        <WifiOff {...ICON_SM} />
        {presence.lastSeenMs ? t('devices.offSeen', { when: timeAgo(presence.lastSeenMs) }) : t('devices.off')}
      </span>
    );
  }
  return (
    <span className="me-word tone-ok" data-presence="online">
      <CircleCheck {...ICON_SM} />
      {presence.kind === 'online' && presence.rttMs !== null ? t('devices.onRtt', { ms: formatNumber(presence.rttMs) }) : t('devices.on')}
    </span>
  );
}

export interface DeviceActions {
  onRename: (device: MeshDevice) => void;
  onRevoke: (device: MeshDevice) => void;
}

/** One of the person's devices: its mark, name, presence, version gap and what it may do, and its "⋯" */
function DeviceRow({ device, mine, canManage, actions }: { device: MeshDevice; mine: MyDevice[] | undefined; canManage: boolean; actions: DeviceActions }) {
  const { t } = useTranslation('me');
  const presence = presenceOf(device, mine);
  const fit = fitOf(device, mine);
  const entries: MenuEntry[] = [
    { id: 'rename', label: t('devices.rename'), icon: Pencil, onSelect: () => actions.onRename(device) },
    ...(device.self ? [] : [{ id: 'revoke', label: t('devices.revoke'), icon: ShieldOff, destructive: true, onSelect: () => actions.onRevoke(device) }]),
  ];
  const facts = [device.holdsPersonKey ? t('devices.holdsKey') : null, t('devices.linked', { when: formatDate(device.enrolledMs) })].filter(Boolean);
  return (
    <li className="me-device" data-testid="me-device" data-device={device.device} data-self={device.self || undefined}>
      <DeviceMark device={device.device} name={device.name} kind={device.self ? selfKind() : 'unknown'} size={36} />
      <div className="me-device-main">
        <div className="me-device-head">
          <span className="me-device-name">{device.name}</span>
          {device.self && <Tag>{t('devices.this')}</Tag>}
        </div>
        <div className="me-device-state">
          <PresenceWord presence={presence} />
          {fit && (
            <span className="me-word tone-warn" data-testid="me-device-fit">
              <TriangleAlert {...ICON_SM} />
              {fit === 'device-too-old' ? t('devices.updateIt') : t('devices.updateThis')}
            </span>
          )}
        </div>
        <span className="small muted me-device-facts">{facts.join(' · ')}</span>
      </div>
      {canManage && <MoreActions entries={entries} label={t('devices.more', { name: device.name })} title={device.name} />}
    </li>
  );
}

/** A revoked device in the fold: what it was, when and why, and Delete, which takes it off the list for good */
function RevokedRow({ device, onForget, busy }: { device: MeshDevice; onForget: (device: MeshDevice) => void; busy: boolean }) {
  const { t } = useTranslation('me');
  const reason = device.revoked?.reason;
  return (
    <li className="me-device is-revoked" data-testid="me-revoked" data-device={device.device}>
      <DeviceMark device={device.device} name={device.name} size={32} revoked />
      <div className="me-device-main">
        <span className="me-device-name">{device.name}</span>
        <span className="small muted">
          {reason ? t('devices.revokedOnWhy', { when: formatDate(device.revoked?.atMs ?? 0), reason }) : t('devices.revokedOn', { when: formatDate(device.revoked?.atMs ?? 0) })}
        </span>
      </div>
      <Tooltip content={t('devices.forget', { name: device.name })}>
        <button type="button" className="icon-btn me-forget" aria-label={t('devices.forget', { name: device.name })} disabled={busy} onClick={() => onForget(device)} data-testid="me-forget">
          <Trash2 {...ICON_SM} />
        </button>
      </Tooltip>
    </li>
  );
}

/** A new device waiting to be approved, while the window is open: Approve opens the steps */
function WaitingRow({ request, onApprove }: { request: MeshEnrolRequest; onApprove: (device: string) => void }) {
  const { t } = useTranslation('me');
  const now = useNow();
  const left = secondsUntil(request.expiresMs, now);
  return (
    <li className="me-device is-waiting" data-testid="me-waiting">
      <DeviceMark device={request.device} name={request.name} size={36} />
      <div className="me-device-main">
        <span className="me-device-name">{t('approve.wants', { name: request.name })}</span>
        <span className="small muted tnum">{left === 0 ? t('approve.expired') : t('approve.expires', { time: formatCountdown(left) })}</span>
      </div>
      <button type="button" className="btn btn-small" onClick={() => onApprove(request.device)} disabled={left === 0} data-testid="me-waiting-approve">
        {t('approve.open')}
      </button>
    </li>
  );
}

/** Dispositivos: the person's devices, the ones waiting to join, and the revoked ones folded (decision 1.6) */
export function DevicesCard({
  devices,
  devicesError,
  mine,
  waiting,
  canManage,
  actions,
  onApprove,
}: {
  devices: MeshDevice[] | undefined;
  devicesError: unknown;
  mine: MyDevice[] | undefined;
  waiting: MeshEnrolRequest[];
  canManage: boolean;
  actions: DeviceActions;
  onApprove: (device: string) => void;
}) {
  const { t } = useTranslation('me');
  const toast = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const forget = useMutation({
    mutationFn: (device: MeshDevice) => meApi.forget(device.device),
    onSuccess: (list, device) => {
      queryClient.setQueryData(meKeys.devices, list);
      toast.success(t('devices.forgotten', { name: device.name }));
    },
    onError: (err) => toast.error(meErrorWords(t, err) ?? t('devices.forgetFailed'), err),
  });
  const { active, revoked } = splitDevices(devices ?? []);

  const askForget = (device: MeshDevice) =>
    void confirm({ title: t('devices.forgetTitle', { name: device.name }), body: t('devices.forgetBody', { name: device.name }), confirmLabel: t('devices.forgetConfirm'), danger: true }).then((ok) => {
      if (ok) forget.mutate(device);
    });

  return (
    <section className="card me-card me-devices" aria-labelledby="me-devices-title" data-testid="me-devices">
      <div className="card-head">
        <h2 id="me-devices-title">{t('devices.title')}</h2>
        {devices && <span className="me-count tnum">{formatNumber(active.length)}</span>}
        {/* Update all my devices, where the versions it changes are listed (decision 4.1 C) */}
        <span className="me-devices-actions">
          <UpdateAllButton devices={mine} />
        </span>
      </div>
      {devicesError ? <ErrorBox error={devicesError} title={meErrorWords(t, devicesError) ?? t('devices.failed')} /> : null}
      {!devices && !devicesError && <Skeleton rows={3} height={18} />}
      <ul className="me-device-list">
        {waiting.filter((request) => request.expiresMs > Date.now()).map((request) => (
          <WaitingRow key={request.device} request={request} onApprove={onApprove} />
        ))}
        {active.map((device) => (
          <DeviceRow key={device.device} device={device} mine={mine} canManage={canManage} actions={actions} />
        ))}
      </ul>
      {revoked.length > 0 && (
        <Collapsible className="me-fold" title={<span data-testid="me-revoked-fold">{t('devices.revokedFold', { n: formatNumber(revoked.length) })}</span>}>
          <ul className="me-device-list">
            {revoked.map((device) => (
              <RevokedRow key={device.device} device={device} onForget={askForget} busy={forget.isPending} />
            ))}
          </ul>
        </Collapsible>
      )}
      {devices && <AutoUpdateRow />}
    </section>
  );
}

/** A device's new name, for every device: it waits for the person's confirmation of the signature */
export function RenameDialog({ device, onClose }: { device: MeshDevice; onClose: () => void }) {
  const { t } = useTranslation('me');
  const toast = useToast();
  const queryClient = useQueryClient();
  const [name, setName] = useState(device.name);
  const rename = useMutation({
    mutationFn: () => meApi.rename(device.device, name.trim()),
    onSuccess: (list) => {
      queryClient.setQueryData(meKeys.devices, list);
      void queryClient.invalidateQueries({ queryKey: meKeys.status });
      toast.success(t('rename.done', { name: name.trim() }));
      onClose();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() && name.trim() !== device.name) rename.mutate();
  };
  return (
    <Dialog
      title={t('rename.title', { name: device.name })}
      onClose={onClose}
      width={420}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('cancel')}
          </button>
          <button type="submit" form="me-rename" className="btn btn-primary me-submit" disabled={rename.isPending || !name.trim() || name.trim() === device.name} data-testid="me-rename-submit" {...waitStates(rename.isPending)}>
            <WaitLabel label={t('rename.confirm')} />
          </button>
        </>
      }
    >
      <form id="me-rename" className="stack" onSubmit={submit}>
        <Field label={t('rename.name')} hint={t('rename.hint')}>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} data-autofocus data-testid="me-rename-name" />
        </Field>
        {rename.error ? <ErrorBox error={rename.error} title={meErrorWords(t, rename.error) ?? t('rename.failed')} /> : null}
      </form>
    </Dialog>
  );
}

/** Revoking a device: final, with an optional reason kept in the signed entry; it waits for the signature */
export function RevokeDialog({ device, onClose }: { device: MeshDevice; onClose: () => void }) {
  const { t } = useTranslation('me');
  const toast = useToast();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const revoke = useMutation({
    mutationFn: () => meApi.revoke(device.device, reason.trim() || null),
    onSuccess: (list) => {
      queryClient.setQueryData(meKeys.devices, list);
      void queryClient.invalidateQueries({ queryKey: meKeys.myDevices });
      toast.success(t('revoke.done', { name: device.name }));
      onClose();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    revoke.mutate();
  };
  return (
    <Dialog
      title={t('revoke.title', { name: device.name })}
      onClose={onClose}
      width={440}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('cancel')}
          </button>
          <button type="submit" form="me-revoke" className="btn btn-danger me-submit" disabled={revoke.isPending} data-testid="me-revoke-submit" {...waitStates(revoke.isPending)}>
            <WaitLabel label={t('revoke.confirm')} />
          </button>
        </>
      }
    >
      <form id="me-revoke" className="stack" onSubmit={submit}>
        <p>{t('revoke.body', { name: device.name })}</p>
        <Field label={t('revoke.reason')} hint={t('revoke.reasonHint')}>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={64} data-autofocus data-testid="me-revoke-reason" />
        </Field>
        {revoke.error ? <ErrorBox error={revoke.error} title={meErrorWords(t, revoke.error) ?? t('revoke.failed')} /> : null}
      </form>
    </Dialog>
  );
}

