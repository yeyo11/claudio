import type { MyDevice } from '@claudio/shared';
import { ChevronDown, CircleCheck, CircleSlash, LayoutList, Monitor, Plus, RefreshCw, TriangleAlert, UserRound, WifiOff, type LucideIcon } from 'lucide-react';
import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { MenuEntry, MenuItem } from '@claudio/ui/components/controls/Menu';
import { MoreActions } from '@claudio/ui/components/controls/MoreActions';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { ICON_SM } from '@claudio/ui/components/icons';
import { DeviceMark } from '@claudio/ui/components/marks';
import { useToast } from '@claudio/ui/components/Toast';
import { formatNumber, timeAgo } from '@claudio/ui/lib/format';
import { isEnrolled, useMeshStatus, useMyDevices } from '../../lib/api/me';
import { outOfRange, switcherOrder, switchState } from '../../lib/devices-model';
import { meshOff } from '../../lib/me-model';
import { useServerScope } from '../../lib/server-scope';
import { thisDeviceKind as selfKind } from './kind';
import { openUpdateAll } from './update-store';

/** A device's presence and fit as the switcher's second line: a word, never a colour alone */
export function deviceStateWord(device: MyDevice, t: TFunction<'devices'>): string {
  switch (switchState(device)) {
    case 'self':
      return t('switcher.this');
    case 'open':
      return device.rttMs !== null ? t('switcher.onlineRtt', { ms: formatNumber(device.rttMs) }) : t('switcher.online');
    case 'off':
      return device.lastSeenMs ? t('switcher.offSeen', { when: timeAgo(device.lastSeenMs) }) : t('switcher.off');
    case 'not-serving':
      return t('switcher.notServing');
    case 'device-too-old':
      return t('switcher.deviceTooOld');
    case 'this-too-old':
      return t('switcher.thisTooOld');
  }
}

/** The tone of that word and its icon: `ok` on, `warn` out of range, neutral off; never a colour alone */
const TONE: Record<ReturnType<typeof switchState>, { tone: string; icon: LucideIcon }> = {
  self: { tone: 'tone-ok', icon: CircleCheck },
  open: { tone: 'tone-ok', icon: CircleCheck },
  off: { tone: 'is-quiet', icon: WifiOff },
  'not-serving': { tone: 'is-quiet', icon: CircleSlash },
  'device-too-old': { tone: 'tone-warn', icon: TriangleAlert },
  'this-too-old': { tone: 'tone-warn', icon: TriangleAlert },
};

function StateWord({ state, word }: { state: ReturnType<typeof switchState>; word: string }) {
  const { tone, icon: Icon } = TONE[state];
  return (
    <span className={`device-state ${tone}`}>
      <Icon {...ICON_SM} aria-hidden />
      {word}
    </span>
  );
}

/** A device's name, which may run past its room: the whole of it in a tooltip on the name itself */
function NameTip({ name, className }: { name: string; className: string }) {
  return (
    <Tooltip content={name}>
      <span className={className} data-tooltip="">
        {name}
      </span>
    </Tooltip>
  );
}

export interface SwitcherActions {
  /** Another device was chosen, or this one again with null */
  switchTo: (device: string | null) => void;
  /** A page of this Claudio (Tú) */
  go: (path: string) => void;
  updateAll: () => void;
}

/**
 * The menu (shared by the dropdown and the phone's sheet): every device, this one first, the off ones
 * greyed and not choosable with their reason (decision 2.4 A); then Update all my devices with the
 * number out of range (4.1 C), and the way to Tú, or Link a device while this is the only one.
 */
export function switcherEntries(devices: readonly MyDevice[], current: string | null, t: TFunction<'devices'>, actions: SwitcherActions): MenuEntry[] {
  const ordered = switcherOrder(devices);
  const self = ordered.find((device) => device.self);
  const chosen = current ?? self?.device ?? '';
  const items: MenuItem[] = ordered.map((device) => {
    const state = switchState(device);
    const word = deviceStateWord(device, t);
    const choosable = state === 'self' || state === 'open';
    return {
      id: device.device,
      text: device.name,
      label: (
        <span className={`device-item ${choosable ? '' : 'is-off'}`.trim()} data-testid="device-item" data-device={device.device} data-state={state}>
          <DeviceMark device={device.device} name={device.name} kind={device.self ? selfKind() : 'unknown'} size={28} />
          <NameTip name={device.name} className="device-item-name" />
        </span>
      ),
      // The word is the second line whether the device opens or not: off, it is also why it cannot
      meta: <StateWord state={state} word={word} />,
      ...(choosable ? {} : { disabled: true }),
    };
  });
  const behind = outOfRange(devices).length;
  const others = devices.some((device) => !device.self);
  return [
    {
      id: 'devices',
      radio: {
        value: chosen,
        onChange: (id) => {
          if (id === chosen) return;
          actions.switchTo(id === self?.device ? null : id);
        },
      },
      items,
    },
    { id: 'sep', separator: true },
    ...(others
      ? [
          {
            id: 'update-all',
            label: t('switcher.updateAll'),
            icon: RefreshCw,
            ...(behind > 0 ? { meta: <StateWord state="device-too-old" word={t('switcher.updateCount', { n: formatNumber(behind) })} /> } : {}),
            onSelect: actions.updateAll,
          },
          { id: 'all', label: t('switcher.all'), icon: LayoutList, onSelect: () => actions.go('/me') },
        ]
      : [{ id: 'link', label: t('switcher.link'), icon: Plus, onSelect: () => actions.go('/me') }]),
  ];
}

/**
 * The device switcher, the crumb's first root (decision 2.1 A; docs/devices-ui.md). Inside another
 * device's scope it names that device by its mark and name only (2.2 A): on a phone, with no status
 * bar, it is what says which machine the page writes to. Only for a person whose device is enrolled;
 * while the mesh cannot run here it shows disabled, and says why when opened (X5 B). Inside a
 * Servers remote it is not drawn: that remote's person is not this one.
 */
export function DeviceSwitcher() {
  const { t } = useTranslation(['devices', 'me']);
  const { remote, deviceId, switchToDevice } = useServerScope();
  const navigate = useNavigate();
  const toast = useToast();
  const inServers = remote && deviceId === null;
  const status = useMeshStatus(!inServers);
  const enrolled = isEnrolled(status.data);
  const devices = useMyDevices(enrolled && !inServers);
  if (inServers) return null;
  const off = meshOff(status.data);
  // The person's own pages (Tú) are this Claudio's: from another device's scope they are a full load away
  const go = deviceId === null ? navigate : (path: string) => window.location.assign(path);

  if (off) {
    const name = status.data?.identity?.deviceName ?? t('switcher.this');
    const entries: MenuEntry[] = [
      { id: 'why', label: t('switcher.unavailable'), icon: CircleSlash, disabled: true, disabledReason: t(`me:off.short.${off}`), meta: t(`me:off.short.${off}`) },
      { id: 'me', label: t('switcher.seeMe'), icon: UserRound, onSelect: () => go('/me') },
    ];
    return (
      <Crumb>
        <MoreActions
          entries={entries}
          label={t('switcher.label')}
          align="start"
          trigger={
            <button type="button" className="select-trigger project-selector device-switcher is-unavailable" data-testid="device-switcher" data-state="off">
              <span className="sr-only">{`${t('switcher.label')}: `}</span>
              <span className="select-value device-switcher-value">
                <Monitor {...ICON_SM} aria-hidden />
                <NameTip name={name} className="device-switcher-name" />
                <CircleSlash {...ICON_SM} className="device-switcher-off" aria-hidden />
                <span className="sr-only">{`, ${t('switcher.unavailable')}`}</span>
              </span>
            </button>
          }
        />
      </Crumb>
    );
  }
  if (!enrolled || !devices.data) return null;

  const list = devices.data;
  const current = deviceId ? list.find((device) => device.device === deviceId) : list.find((device) => device.self);
  // A device the list has not answered for yet still has no name: the button names nobody until it has
  const name = current?.name ?? '';
  const entries = switcherEntries(list, deviceId, t, {
    switchTo: (device) => {
      const target = list.find((d) => d.device === device);
      void switchToDevice(device).catch((error: unknown) => toast.error(t('switcher.switchFailed', { name: target?.name ?? '' }), error));
    },
    go,
    updateAll: () => openUpdateAll(),
  });

  return (
    <Crumb>
      <MoreActions
        entries={entries}
        label={t('switcher.label')}
        align="start"
        trigger={
          <button type="button" className="select-trigger project-selector device-switcher" data-testid="device-switcher" data-device={current?.device} data-remote={deviceId ? '' : undefined}>
            <span className="sr-only">{`${t('switcher.label')}: `}</span>
            <span className="select-value device-switcher-value">
              {current ? <DeviceMark device={current.device} name={current.name} kind={current.self ? selfKind() : 'unknown'} size={20} /> : <Monitor {...ICON_SM} aria-hidden />}
              <NameTip name={name} className="device-switcher-name" />
            </span>
            <ChevronDown {...ICON_SM} className="select-chevron" aria-hidden />
          </button>
        }
      />
    </Crumb>
  );
}

/** The switcher and the separator after it, as the project selector's crumb */
function Crumb({ children }: { children: ReactNode }) {
  return (
    <>
      <span className="project-scope device-scope">{children}</span>
      <span className="crumb-sep" aria-hidden>
        /
      </span>
    </>
  );
}
