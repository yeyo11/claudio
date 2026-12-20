import type { DeviceCopiesDevice, DeviceCopiesView } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@claudio/ui/components/controls/Toggle';
import { Dialog } from '@claudio/ui/components/Dialog';
import { FullText } from '@claudio/ui/components/FullText';
import { ICON_SM } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { ErrorBox, Skeleton } from '@claudio/ui/components/ui';
import { formatNumber, formatStorage, timeAgo } from '@claudio/ui/lib/format';
import { useCopyErrorWords } from '../../components/devices/ContinueHere';
import { MyDeviceMark } from '../../components/devices/MyDeviceMark';
import { copiesApi, copiesKeys, useCopiesView } from '../../lib/api/copies';
import { devicesKeys } from '../../lib/api/devices';

/*
 * Tú: keeping my other devices' chats here (docs/plans/chats-across-devices.md, D3 and D4). One
 * switch, the one setting there is; what the copies take against their cap; the low-disk floor; and
 * per device what is kept, with Delete. The caps are constants, so they are said, never set.
 */

function EraseDialog({ device, onClose }: { device: DeviceCopiesDevice; onClose: () => void }) {
  const { t } = useTranslation('devices');
  const words = useCopyErrorWords();
  const queryClient = useQueryClient();
  const erase = useMutation({
    mutationFn: () => copiesApi.forget(device.device),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: copiesKeys.view });
      void queryClient.invalidateQueries({ queryKey: devicesKeys.chats });
      void queryClient.invalidateQueries({ queryKey: devicesKeys.orchestrations });
      onClose();
    },
  });
  return (
    <Dialog
      title={t('copies.me.eraseTitle', { name: device.name })}
      onClose={onClose}
      width={440}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('copies.continue.cancel')}
          </button>
          <button type="button" className="btn btn-danger" onClick={() => erase.mutate()} disabled={erase.isPending} data-testid="copies-erase-confirm" aria-busy={erase.isPending || undefined}>
            {t('copies.me.eraseConfirm')}
          </button>
        </>
      }
    >
      <div className="stack">
        <p>{t('copies.me.eraseBody', { name: device.name })}</p>
        {erase.error ? <ErrorBox error={words(t('copies.me.eraseFailed'), erase.error)} /> : null}
      </div>
    </Dialog>
  );
}

function CopyDeviceRow({ device, onErase }: { device: DeviceCopiesDevice; onErase: () => void }) {
  const { t } = useTranslation('devices');
  const line = [
    t('copies.me.device', { copied: formatNumber(device.copied), chats: formatNumber(device.chats), size: formatStorage(device.bytes) }),
    device.pulledAt ? t('copies.me.pulled', { when: timeAgo(device.pulledAt) }) : t('copies.me.never'),
  ].join(' · ');
  return (
    <li className="copies-device" data-testid="copies-device" data-device={device.device}>
      <MyDeviceMark device={device.device} name={device.name} size={24} />
      <span className="copies-device-text">
        <FullText className="copies-device-name ellipsis">{device.name}</FullText>
        <span className="small muted tnum">{line}</span>
        {/* The round's own error is the server's English: the line says it failed, in words */}
        {device.error && (
          <span className="small tone-warn copies-device-error">
            <TriangleAlert {...ICON_SM} aria-hidden />
            {t('copies.me.pullFailed')}
          </span>
        )}
      </span>
      {(device.chats > 0 || device.bytes > 0 || device.orchestrations > 0) && (
        <button type="button" className="btn btn-small btn-ghost" onClick={onErase} aria-label={t('copies.me.eraseLabel', { name: device.name })} data-testid="copies-erase">
          {t('copies.me.erase')}
        </button>
      )}
    </li>
  );
}

/** The card's body once the view is here; split out so it can be drawn from a view in tests */
export function CopiesBody({ view, onToggle, toggling, onErase }: { view: DeviceCopiesView; onToggle: (keep: boolean) => void; toggling: boolean; onErase: (device: DeviceCopiesDevice) => void }) {
  const { t } = useTranslation('devices');
  const keep = view.settings.keep;
  return (
    <>
      <div className="update-auto copies-keep" data-testid="copies-keep">
        <div className="update-auto-text">
          <span className="update-auto-title" id="copies-keep-title">
            {t('copies.me.keep')}
          </span>
          <span className="small muted">{keep ? t('copies.me.keepHint') : t('copies.me.keepOff')}</span>
          <span className="small muted tnum" data-testid="copies-size">
            {t('copies.me.sizeLabel')}: {t('copies.me.size', { used: formatStorage(view.totalBytes), limit: formatStorage(view.limitBytes) })}
          </span>
        </div>
        <Switch checked={keep} disabled={toggling} onChange={onToggle} aria-label={t('copies.me.keep')} />
      </div>
      {view.lowDisk && (
        <p className="small tone-warn copies-low" role="status" data-testid="copies-low-disk">
          <TriangleAlert {...ICON_SM} aria-hidden />
          {t('copies.me.lowDisk')}
        </p>
      )}
      {view.devices.length > 0 ? (
        <ul className="copies-devices list-plain" aria-label={t('copies.me.devices')}>
          {view.devices.map((device) => (
            <CopyDeviceRow key={device.device} device={device} onErase={() => onErase(device)} />
          ))}
        </ul>
      ) : (
        <p className="small muted">{t('copies.me.none')}</p>
      )}
    </>
  );
}

export function CopiesCard() {
  const { t } = useTranslation('devices');
  const toast = useToast();
  const words = useCopyErrorWords();
  const queryClient = useQueryClient();
  const view = useCopiesView(true);
  const [erasing, setErasing] = useState<DeviceCopiesDevice | null>(null);
  const set = useMutation({
    mutationFn: (keep: boolean) => copiesApi.update({ keep }),
    onSuccess: (next) => queryClient.setQueryData(copiesKeys.view, next),
    onError: (error) => toast.error(words(t('copies.me.failed'), error)),
  });
  return (
    <section className="card me-card copies-card" aria-labelledby="copies-title" data-testid="copies-card">
      <div className="card-head">
        <h2 id="copies-title">{t('copies.me.title')}</h2>
      </div>
      {view.isPending ? (
        <Skeleton rows={2} height={18} />
      ) : view.error || !view.data ? (
        <ErrorBox error={words(t('copies.me.readFailed'), view.error)} />
      ) : (
        <CopiesBody view={view.data} toggling={set.isPending} onToggle={(keep) => set.mutate(keep)} onErase={setErasing} />
      )}
      {erasing && <EraseDialog device={erasing} onClose={() => setErasing(null)} />}
    </section>
  );
}
