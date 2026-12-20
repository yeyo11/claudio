import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { Empty, Skeleton } from '@claudio/ui/components/ui';
import { timeAgo } from '@claudio/ui/lib/format';
import { LOCAL_SERVER_ID } from '@claudio/ui/lib/server-scope';
import { ApiRequestError } from '../../api';
import { useMyDevices } from '../../lib/api/me';
import { useAuthChallenge, useAuthSettled, useHostRefusal } from '../../lib/auth';
import { codeKey, knownCode, switchState } from '../../lib/devices-model';
import { compatibility, readMeta, SERVER_META_KEY } from '../../lib/server-meta';
import { addressOnServer } from '../../lib/server-routes';
import { Unreachable } from '../Unreachable';

/** How often the list is read again while its pages are open: it is this Claudio's own, so it is cheap, and it is how a quiet page learns the device went off, and that it is back */
const DEVICE_POLL_MS = 5_000;

/** A state of the gate drawn with no shell around it, as `RouteError` is, and the tab named after it */
function GateState({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} · Claudio`;
  }, [title]);
  return <main className="route-error">{children}</main>;
}

/**
 * Inside another of the person's devices (`/d/<id>/…`, docs/devices-ui.md), the pages wait for that
 * device to be known and to answer, as a Servers remote's do (lib/server-scope.tsx): a device that is
 * off, not serving, out of range or no longer the person's gets a plain screen that says so, with the
 * way back to this device, instead of pages that fail one by one. The device list is this Claudio's
 * (the hub's); `/meta` is the device's own, through the mesh gateway. A device that goes off with its
 * pages open is the same: their first refused read asks both again (main.tsx, `deviceGone`).
 */
export function DeviceScopeGate({ device, children }: { device: string; children: ReactNode }) {
  const { t } = useTranslation('devices');
  const { pathname } = useLocation();
  const challenge = useAuthChallenge();
  const refusal = useHostRefusal();
  const settled = useAuthSettled();
  const hubFirst = challenge !== null || refusal !== null || !settled;
  const devices = useMyDevices(!hubFirst, DEVICE_POLL_MS);
  const known = devices.data?.find((d) => d.device === device);
  const state = known ? switchState(known) : null;
  // Only a device that can answer is asked: an off one is said at once, never waited on
  const meta = useQuery({ queryKey: SERVER_META_KEY, queryFn: ({ signal }) => readMeta(signal), enabled: !hubFirst && state === 'open', retry: 1, staleTime: 30_000, refetchInterval: (query) => (query.state.status === 'error' ? DEVICE_POLL_MS : false) });
  // A retry puts the query back to pending: the screen stays, with Retry saying it is trying
  const wasDown = useRef(false);
  if (meta.isError) wasDown.current = true;

  // Back again: what its pages asked while it was away and was refused is asked anew
  const client = useQueryClient();
  const away = known !== undefined && (state === 'off' || state === 'not-serving' || meta.isError);
  const wasAway = useRef(false);
  useEffect(() => {
    if (wasAway.current && !away) void client.invalidateQueries({ predicate: (query) => query.state.status === 'error' });
    wasAway.current = away;
  }, [away, client]);

  if (!settled) return null;
  if (hubFirst) return <>{children}</>;

  const thisName = devices.data?.find((d) => d.self)?.name ?? t('scope.thisDevice');
  const name = known?.name ?? t('gate.fallbackName');
  const back = (
    <a href={addressOnServer(pathname, LOCAL_SERVER_ID)} className="btn" data-testid="device-gate-back">
      {t('gate.back', { name: thisName })}
    </a>
  );
  const all = (
    <a href="/me" className="btn">
      {t('gate.all')}
    </a>
  );
  const actions = (
    <span className="route-error-actions">
      {back}
      {all}
    </span>
  );

  if (devices.isPending) return <Skeleton rows={4} />;
  if (devices.isError) {
    return (
      <GateState title={t('gate.meshTitle')}>
        <Empty illustration="offline" size="md" heading title={t('gate.meshTitle')} action={actions}>
          {t('gate.meshBody')}
        </Empty>
      </GateState>
    );
  }
  if (!known) {
    return (
      <GateState title={t('gate.goneTitle')}>
        <Empty illustration="not-found" size="md" heading title={t('gate.goneTitle')} action={actions}>
          {t('gate.goneBody')}
        </Empty>
      </GateState>
    );
  }
  if (state === 'device-too-old' || state === 'this-too-old') {
    const title = t('gate.needsUpdateTitle', { name });
    return (
      <GateState title={title}>
        <Empty illustration="install" size="md" heading title={title} action={actions}>
          <span data-testid="device-gate-update">{state === 'device-too-old' ? t('gate.deviceTooOld', { name }) : t('gate.thisTooOld', { name })}</span>
        </Empty>
      </GateState>
    );
  }
  const retry = () => {
    void devices.refetch();
    if (state === 'open') void meta.refetch();
  };
  if (state === 'off' || state === 'not-serving' || meta.isError || (wasDown.current && meta.isPending)) {
    const code = meta.error instanceof ApiRequestError ? knownCode(meta.error.code) : null;
    const off = state === 'off' || code === 'forward.device-offline';
    const reason = state === 'not-serving' ? t('codes.forward_not-serving') : code ? t(`codes.${codeKey(code)}`) : t('update.unknownReason');
    const title = off ? t('gate.offTitle', { name }) : t('gate.unreachableTitle', { name });
    return (
      <GateState title={title}>
        <Unreachable
          remote={{
            name,
            address: null,
            title,
            retrying: devices.isFetching || meta.isFetching,
            onRetry: retry,
            actions: (
              <>
                {back}
                {all}
              </>
            ),
            body: (
              <span data-testid="device-gate-reason" data-state={off ? 'off' : 'unreachable'}>
                {off ? t('gate.offBody', { name }) : t('gate.unreachableBody', { name, reason })}
                {off && known.lastSeenMs ? ` ${t('gate.offSeen', { name, when: timeAgo(known.lastSeenMs) })}` : ''}
              </span>
            ),
          }}
        />
      </GateState>
    );
  }
  if (!meta.data) return <Skeleton rows={4} />;
  const fit = compatibility(meta.data);
  if (fit === 'ok') return <>{children}</>;
  const title = t('gate.needsUpdateTitle', { name });
  return (
    <GateState title={title}>
      <Empty illustration="install" size="md" heading title={title} action={actions}>
        <span data-testid="device-gate-update">{fit === 'server-too-old' ? t('gate.deviceTooOld', { name }) : t('gate.thisTooOld', { name })}</span>
      </Empty>
    </GateState>
  );
}
