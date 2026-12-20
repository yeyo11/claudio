import { useQuery } from '@tanstack/react-query';
import { ArrowUpCircle, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { useMyDevices } from '../lib/api/me';
import { BUILD_VERSION } from '../lib/reload';
import { isNewerVersion, readMeta } from '../lib/server-meta';
import { useServerScope } from '../lib/server-scope';
import { settingsHref } from '../pages/config/settingsGroups';

/**
 * The other device's version when it is newer than this page's own build, else null. Inside another
 * device the page is this device's build driving that device's API (docs/mesh-devices.md, "The
 * version range"): the routes may well fit (the scope gate checks that), yet what the newer release
 * draws does not show here, which is how a build on 0.15.0 drew 0.16.0's subagent messages as the
 * person's bubbles. A reload cannot fix that; updating this Claudio does.
 */
export function remoteAhead(remote: boolean, remoteVersion: string | null | undefined, build: string): string | null {
  if (!remote || !build || !remoteVersion) return null;
  return isNewerVersion(remoteVersion, build) ? remoteVersion : null;
}

/** Versions already waved away in this tab, so a dismissal holds across the other device's pages */
const dismissed = new Set<string>();

/**
 * The notice inside another device's pages when that device runs a newer Claudio than the one this
 * page was built from. It blocks nothing and takes the reload banner's place, with the one action
 * that helps: this Claudio's own updates, outside the device's scope.
 */
export function ServerSkewBanner({ build = BUILD_VERSION }: { build?: string }) {
  const { t } = useTranslation('devices');
  const { remote, serverId, deviceId } = useServerScope();
  // The same query the scope gate makes: answered from its cache, never a second request
  const meta = useQuery({ queryKey: ['server-meta'], queryFn: ({ signal }) => readMeta(signal), enabled: remote, retry: 1, staleTime: 30_000 });
  const devices = useMyDevices(deviceId !== null);
  const ahead = remoteAhead(remote, meta.data?.version, build);
  const [, setTick] = useState(0);
  if (!ahead || dismissed.has(`${serverId}:${ahead}`)) return null;
  const name = devices.data?.find((device) => device.device === deviceId)?.name ?? t('gate.fallbackName');
  return (
    <div className="alert alert-warn reload-banner" role="status" data-testid="server-skew-banner">
      <ArrowUpCircle className="alert-icon" {...ICON_SM} />
      <span className="alert-body reload-banner-text">{t('skew.text', { name, remote: ahead, local: build })}</span>
      {/* A plain link: it leaves the device's scope for this Claudio's own Settings */}
      <a className="btn btn-small" href={settingsHref('general', { section: 'updates' })}>
        {t('skew.action')}
      </a>
      <button
        type="button"
        className="icon-btn"
        aria-label={t('skew.dismiss')}
        onClick={() => {
          dismissed.add(`${serverId}:${ahead}`);
          setTick((n) => n + 1);
          // The button goes with the banner: focus goes on to the page, never to the body
          document.getElementById('main')?.focus();
        }}
      >
        <X {...ICON} />
      </button>
    </div>
  );
}
