import type { MyDevice, MyDeviceUpdate, MyDevicesUpdate } from '@claudio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpCircle, CircleAlert, CircleCheck, Info, RefreshCw, TriangleAlert, WifiOff, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { Switch } from '@claudio/ui/components/controls/Toggle';
import { Dialog } from '@claudio/ui/components/Dialog';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { DeviceMark } from '@claudio/ui/components/marks';
import { Spinner } from '@claudio/ui/components/Spinner';
import { useToast } from '@claudio/ui/components/Toast';
import { ErrorBox, Skeleton } from '@claudio/ui/components/ui';
import { timeAgo, timeUntil } from '@claudio/ui/lib/format';
import { activeDeviceId } from '@claudio/ui/lib/server-scope';
import { ApiRequestError } from '../../api';
import { devicesApi, devicesKeys, useAutoUpdate, useUpdatePlan } from '../../lib/api/devices';
import { isEnrolled, meKeys, useMeshStatus, useMyDevices } from '../../lib/api/me';
import { actingCount, codeKey, hasOtherDevices, knownCode, outcomeKey, outcomeTone, outOfRange, switcherOrder, updateOrder, updateTarget } from '../../lib/devices-model';
import { thisDeviceKind as selfKind } from './kind';
import { onOpenUpdateAll, openUpdateAll, setUpdateResult, useUpdateResult } from './update-store';

const TONE_ICON: Record<ReturnType<typeof outcomeTone>, LucideIcon> = { ok: CircleCheck, warn: TriangleAlert, bad: CircleAlert, muted: Info };

/** The reason a code names, in words; the server's message when this build does not know the code */
export function codeWords(t: TFunction<'devices'>, code: string | null, message: string | null): string {
  const known = knownCode(code);
  return known ? t(`codes.${codeKey(known)}`) : (message ?? t('update.unknownReason'));
}

/** What one device will do or did, in a sentence: `plan` before the update, `outcome` after it */
function outcomeSentence(t: TFunction<'devices'>, device: MyDeviceUpdate, kind: 'plan' | 'outcome'): string {
  const values = { name: device.name, target: device.target ?? '', reason: codeWords(t, device.code, device.message) };
  const key = outcomeKey(device);
  // Every key of `outcomeKey` exists under both `plan` and `outcome`; the cast names the union
  return t(`update.${kind}.${key as 'up-to-date'}`, values);
}

/** The version line under a device: where it goes, or what it runs */
function versionLine(t: TFunction<'devices'>, device: MyDeviceUpdate): string | null {
  if (device.version && device.target && device.target !== device.version) return t('update.fromTo', { from: device.version, to: device.target });
  if (device.version) return t('update.runs', { version: device.version });
  return null;
}

/** One device's row in the confirmation and in the result: its mark, name, sentence and versions */
function DeviceOutcome({ device, kind }: { device: MyDeviceUpdate; kind: 'plan' | 'outcome' }) {
  const { t } = useTranslation('devices');
  const tone = outcomeTone(device.outcome);
  const off = device.outcome === 'off';
  const Icon = off ? WifiOff : TONE_ICON[tone];
  // Only a download moves: it is the one thing on the list that is happening now (night-shift: braille beside a verb)
  const moving = kind === 'outcome' && device.outcome === 'started';
  const line = versionLine(t, device);
  return (
    <li className="update-device" data-testid="update-device" data-device={device.device} data-outcome={device.outcome}>
      <DeviceMark device={device.device} name={device.name} kind={device.self ? selfKind() : 'unknown'} size={32} />
      <div className="update-device-main">
        <span className="update-device-name">{device.name}</span>
        <span className={`update-device-word ${tone === 'muted' ? 'muted' : `tone-${tone}`}`}>
          {moving ? <Spinner /> : <Icon {...ICON_SM} aria-hidden />}
          <span>{outcomeSentence(t, device, kind)}</span>
        </span>
        {line && <span className="small muted tnum update-device-version">{line}</span>}
      </div>
    </li>
  );
}

/**
 * The confirmation (decision 4.2 A): what each device would do, asked of every device first
 * (`GET /me/devices/update`, which changes nothing), and one action that names how many it changes.
 * Started, the result is kept until "Close" and shown on Tú (4.3 A), where the dialog leads.
 */
function UpdateAllDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('devices');
  const toast = useToast();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const plan = useUpdatePlan(true);
  const count = actingCount(plan.data);
  const start = useMutation({
    mutationFn: () => devicesApi.update(),
    onSuccess: (result) => {
      setUpdateResult(result);
      void queryClient.invalidateQueries({ queryKey: meKeys.myDevices });
      onClose();
      // The result lives on Tú, this device's page: from another device's scope that is a full load away
      if (activeDeviceId() !== null) window.location.assign('/me');
      else if (pathname !== '/me') navigate('/me');
    },
    onError: (error) => toast.error(t('update.failed'), error),
  });
  // The rows are drawn from the device list at once and filled in when the plan arrives (each device
  // answers within 20 s), in the same order, so nothing moves under the person's eyes
  const known = useMyDevices(true).data;
  const order = switcherOrder(known ?? []).map((device) => device.device);
  const rank = (id: string): number => (order.includes(id) ? order.indexOf(id) : order.length);
  const planned = plan.data ? [...plan.data.devices].sort((a, b) => rank(a.device) - rank(b.device)) : [];
  const nothingToDo = plan.data !== undefined && count === 0;
  const title = plan.data && count > 0 ? t('update.title', { version: updateTarget(plan.data) }) : t('update.titleNone');
  return (
    <Dialog
      title={title}
      onClose={onClose}
      width={520}
      footer={
        <>
          {/* Close in both states, where it stands: the plan arriving never moves or renames the focused button */}
          <button type="button" className="btn" onClick={onClose}>
            {t('update.close')}
          </button>
          {/* With nothing any device can do the start is out of sight and out of reach, its place kept */}
          <button
            type="button"
            className={`btn btn-primary update-start ${nothingToDo ? 'is-reserved' : ''}`.trim()}
            disabled={count === 0 || start.isPending}
            aria-hidden={nothingToDo || undefined}
            tabIndex={nothingToDo ? -1 : undefined}
            onClick={() => start.mutate()}
            data-testid={nothingToDo ? undefined : 'update-start'}
          >
            {start.isPending && <Spinner />}
            {count > 0 ? t('update.start', { count }) : t('update.action')}
          </button>
        </>
      }
    >
      <div className="stack update-dialog" data-testid="update-dialog">
        {plan.error ? <ErrorBox error={plan.error} title={t('update.planFailed')} /> : null}
        {plan.isPending && (
          <ul className="update-list list-plain" aria-busy="true">
            {switcherOrder(known ?? []).map((device) => (
              <li key={device.device} className="update-device">
                <DeviceMark device={device.device} name={device.name} kind={device.self ? selfKind() : 'unknown'} size={32} />
                <div className="update-device-main">
                  <span className="update-device-name">{device.name}</span>
                  <Skeleton rows={1} height={14} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {plan.data && (
          <ul className="update-list list-plain">
            {planned.map((device) => (
              <DeviceOutcome key={device.device} device={device} kind="plan" />
            ))}
          </ul>
        )}
        {/* One line for what the dialog is waiting for, then for why nothing would change: the same place */}
        <p className="small muted update-dialog-note" role="status" data-testid={nothingToDo ? 'update-nothing' : undefined}>
          {plan.isPending
            ? t('update.loading')
            : nothingToDo
              ? plan.data.devices.every((d) => d.outcome === 'up-to-date' || d.outcome === 'newer' || d.outcome === 'off')
                ? t('update.upToDate')
                : t('update.nothing')
              : '\u00a0'}
        </p>
      </div>
    </Dialog>
  );
}

/** Opens the confirmation wherever it is asked for: the switcher's menu, Tú, the version notice */
export function UpdateAllHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => onOpenUpdateAll(() => setOpen(true)), []);
  return open ? <UpdateAllDialog onClose={() => setOpen(false)} /> : null;
}

/** How long the result follows a download it started: long enough for a release to arrive */
const FOLLOW_MS = 10 * 60_000;
const FOLLOW_EVERY_MS = 5_000;

/**
 * A download (`started`, the server bundle) applies only when the update is asked again once it is
 * downloaded (docs/mesh-devices.md). While the card is on screen it asks each such device what it
 * would do now, and once one would apply, asks for the update again: the result then says it applies
 * when nothing runs, with no second click. Closed earlier, the next Update all (or the automatic one)
 * applies it.
 */
function useFollowDownloads(result: MyDevicesUpdate | null) {
  const downloading = result?.devices.filter((device) => device.outcome === 'started' && device.via === 'server-bundle') ?? [];
  const since = useRef(Date.now());
  const asked = useRef(false);
  const follow = downloading.length > 0 && Date.now() - since.current < FOLLOW_MS;
  const plan = useQuery({ queryKey: [...devicesKeys.updatePlan, 'follow'], queryFn: ({ signal }) => devicesApi.updatePlan({ signal }), enabled: follow, refetchInterval: FOLLOW_EVERY_MS, retry: false });
  useEffect(() => {
    if (!result || !plan.data || asked.current) return;
    const ready = downloading.some((device) => plan.data.devices.find((d) => d.device === device.device)?.outcome === 'applying');
    if (!ready) return;
    asked.current = true;
    void devicesApi
      .update()
      .then((next) => {
        const changed = new Map(next.devices.map((device) => [device.device, device]));
        // Only what was downloading moves on; the rest of the card stays what the person read
        setUpdateResult({ ...result, devices: result.devices.map((device) => (device.outcome === 'started' && device.via === 'server-bundle' ? (changed.get(device.device) ?? device) : device)) });
      })
      .catch(() => {
        // The card keeps saying "Downloading"; the next Update all applies it
      })
      .finally(() => {
        asked.current = false;
      });
  }, [plan.data, result, downloading]);
}

/** The result of Update all my devices, one row per device, until "Close" (decision 4.3 A) */
export function UpdateResults() {
  const { t } = useTranslation('devices');
  const result = useUpdateResult();
  useFollowDownloads(result);
  if (!result) return null;
  return (
    <section className="card update-result" aria-labelledby="update-result-title" data-testid="update-result">
      <div className="card-head">
        <h2 id="update-result-title">{t('update.result', { version: updateTarget(result) })}</h2>
        <button type="button" className="btn btn-small" onClick={() => setUpdateResult(null)} data-testid="update-result-close">
          {t('update.close')}
        </button>
      </div>
      <ul className="update-list list-plain" aria-live="polite">
        {updateOrder(result.devices).map((device) => (
          <DeviceOutcome key={device.device} device={device} kind="outcome" />
        ))}
      </ul>
    </section>
  );
}

/** "Update all", where the device list of Tú starts (decision 4.1 C); only with another device to update */
export function UpdateAllButton({ devices }: { devices: readonly MyDevice[] | undefined }) {
  const { t } = useTranslation('devices');
  if (!hasOtherDevices(devices)) return null;
  return (
    <button type="button" className="btn btn-small" onClick={openUpdateAll} data-testid="update-all-open">
      <RefreshCw {...ICON_SM} aria-hidden /> {t('update.action')}
    </button>
  );
}

/** Devices already waved away in this browser, by device and range, so a later range asks again */
const NOTICE_KEY = 'claudio.devices.rangeNoticeDismissed';

function dismissedNotices(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(NOTICE_KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}

const noticeId = (device: MyDevice): string => `${device.device}:${device.fit}:${device.apiVersion?.current ?? '?'}`;

/**
 * The notice under the top bar when one of the person's devices runs a Claudio this one cannot talk
 * to (decision 4.1 C). Update all helps only when this device is the old one: a device too old for
 * this one cannot be reached through the gateway, so the notice says to update it there.
 */
export function VersionNotice() {
  const { t } = useTranslation('devices');
  const status = useMeshStatus(activeDeviceId() === null);
  const enrolled = isEnrolled(status.data) && activeDeviceId() === null;
  const devices = useMyDevices(enrolled);
  const [dismissed, setDismissed] = useState(dismissedNotices);
  if (!enrolled) return null;
  const behind = outOfRange(devices.data ?? []).filter((device) => !dismissed.has(noticeId(device)));
  const first = behind[0];
  if (!first) return null;
  const helps = behind.some((device) => device.fit === 'this-too-old');
  const text =
    behind.length > 1
      ? t('update.notice.many', { count: behind.length })
      : first.fit === 'this-too-old'
        ? t('update.notice.thisTooOld', { name: first.name })
        : t('update.notice.deviceTooOld', { name: first.name });
  const dismiss = () => {
    const next = new Set(dismissed);
    for (const device of behind) next.add(noticeId(device));
    try {
      localStorage.setItem(NOTICE_KEY, JSON.stringify([...next]));
    } catch {
      // Kept for this page only
    }
    setDismissed(next);
    document.getElementById('main')?.focus();
  };
  return (
    <div className="alert alert-warn reload-banner" role="status" data-testid="device-range-notice">
      <ArrowUpCircle className="alert-icon" {...ICON_SM} />
      <span className="alert-body reload-banner-text">{text}</span>
      {helps && (
        <button type="button" className="btn btn-small" onClick={openUpdateAll}>
          {t('update.action')}
        </button>
      )}
      <button type="button" className="icon-btn" aria-label={t('update.notice.dismiss')} onClick={dismiss}>
        <X {...ICON} />
      </button>
    </div>
  );
}

/**
 * "Keep my devices up to date" (decision 4.4 B): a person's setting, kept by this device, that runs
 * Update all my devices on its own every hour, never to an older version and applying only when
 * nothing runs. Its consequence is the line under it: when it last ran and what it did, or why not.
 */
export function AutoUpdateRow() {
  const { t } = useTranslation('devices');
  const toast = useToast();
  const queryClient = useQueryClient();
  const view = useAutoUpdate(true);
  const set = useMutation({
    mutationFn: (enabled: boolean) => devicesApi.setAutoUpdate({ enabled }),
    onSuccess: (next) => queryClient.setQueryData(devicesKeys.autoUpdate, next),
    onError: (error) => toast.error(t('update.auto.failed'), error),
  });
  const data = view.data;
  const last = data?.runs[0];
  const unavailable = view.error instanceof ApiRequestError && view.error.status === 503;
  let line: string;
  if (unavailable) line = t('update.auto.unavailable');
  else if (!last) line = t('update.auto.never');
  else if (last.skipped) line = t('update.auto.lastSkipped', { when: timeAgo(last.atMs), reason: codeWords(t, last.skipped, null) });
  else {
    const updating = last.devices.filter((device) => device.outcome === 'started' || device.outcome === 'applying').length;
    line = t('update.auto.last', { when: timeAgo(last.atMs), summary: updating > 0 ? t('update.auto.summaryUpdated', { count: updating }) : t('update.auto.summaryNone') });
  }
  const next = data?.settings.enabled && data.nextRunMs ? t('update.auto.next', { when: timeUntil(Math.round(data.nextRunMs / 1000)) }) : null;
  return (
    <div className="update-auto" data-testid="auto-update">
      <div className="update-auto-text">
        <span className="update-auto-title" id="auto-update-title">
          {t('update.auto.title')}
        </span>
        <span className="small muted">{t('update.auto.hint')}</span>
        <span className="small muted tnum" data-testid="auto-update-line">
          {line}
          {next ? ` · ${next}` : ''}
        </span>
      </div>
      <Switch
        checked={data?.settings.enabled ?? false}
        disabled={!data || set.isPending}
        onChange={(on) => set.mutate(on)}
        aria-label={t('update.auto.title')}
      />
    </div>
  );
}
