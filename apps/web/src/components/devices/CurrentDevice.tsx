import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { DeviceMark } from '@claudio/ui/components/marks';
import { activeDeviceId, LOCAL_SERVER_ID } from '@claudio/ui/lib/server-scope';
import { useMyDevices } from '../../lib/api/me';
import { addressOnServer } from '../../lib/server-routes';

/**
 * The device this page drives and this one, while the page is another device's (`/d/<id>/…`); null
 * on this device. Read from this Claudio's own device list, which the switcher reads too.
 */
function useScopeDevices() {
  const deviceId = activeDeviceId();
  const devices = useMyDevices(deviceId !== null);
  if (!deviceId) return null;
  const current = devices.data?.find((device) => device.device === deviceId) ?? null;
  const self = devices.data?.find((device) => device.self) ?? null;
  return current ? { current, self } : null;
}

/** The way back to this device, on the page the person is on: a full load, as switching is */
function useBackHref(): string {
  const { pathname } = useLocation();
  return addressOnServer(pathname, LOCAL_SERVER_ID);
}

/**
 * The status bar's first item inside another device's scope (docs/devices-ui.md): its mark and name,
 * and "Back to <this device>". The crumb already names it (decision 2.2 A); the bar says the way back.
 */
export function StatusBarDevice() {
  const { t } = useTranslation('devices');
  const scope = useScopeDevices();
  const back = useBackHref();
  if (!scope) return null;
  const { current, self } = scope;
  return (
    <>
      <span className="statusbar-item statusbar-server" data-testid="statusbar-device">
        <DeviceMark device={current.device} name={current.name} size={16} />
        <span className="ellipsis" title={current.name}>
          {current.name}
        </span>
      </span>
      <a href={back} className="statusbar-item" data-testid="statusbar-device-back">
        {t('scope.backTo', { name: self?.name ?? t('scope.thisDevice') })}
      </a>
    </>
  );
}

/** The phone has no status bar: the More sheet carries the same, as the card it shows the connection in */
export function MoreDevice() {
  const { t } = useTranslation('devices');
  const scope = useScopeDevices();
  const back = useBackHref();
  if (!scope) return null;
  const { current, self } = scope;
  return (
    <a href={back} className="more-connection more-server" data-testid="more-device">
      <DeviceMark device={current.device} name={current.name} size={28} />
      <span className="more-connection-text">
        <span className="more-connection-title ellipsis" title={current.name}>
          {current.name}
        </span>
        <span className="more-connection-detail ellipsis">{t('scope.backTo', { name: self?.name ?? t('scope.thisDevice') })}</span>
      </span>
    </a>
  );
}
