import type { SharedProject, SharedTrackerSync, TrackerSyncOwner } from '@claudio/shared';
import { RefreshCw, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ICON_SM } from '@claudio/ui/components/icons';
import { DeviceMark, PersonMark } from '@claudio/ui/components/marks';
import { Skeleton } from '@claudio/ui/components/ui';
import { formatDuration } from '@claudio/ui/lib/format';
import { useTrackerSync } from '../../../lib/api/sharing';
import { trackerWords } from '../../../lib/trackers';
import { IntakePolicySection, MyIntakeSection, SharedSection } from './Intake';
import { sharedErrorWords } from './words';

/**
 * The project settings' Compartir tab (decisions 6.4 A, 6.5 C and 11.1 B): the owner's intake policy,
 * this person's own intake, and who syncs each of the project's trackers. Members and invites live
 * in the project's Personas tab.
 */
export function ShareTab({ shared }: { shared: SharedProject }) {
  return (
    <div className="shared-tab" data-testid="shared-tab">
      <IntakePolicySection shared={shared} />
      <MyIntakeSection shared={shared} />
      <TrackerSyncSection shared={shared} />
    </div>
  );
}

/** Whole hours since the owner last said it syncs: "sin noticias desde hace 26 h" reads in hours, past a day too */
export function quietHours(since: string, now: number = Date.now()): number {
  return Math.max(1, Math.floor((now - Date.parse(since)) / 3_600_000));
}

/** How long the owner has synced, to the minute: "desde hace 13 min", "for 2 h 5 min"; never seconds */
export function syncedFor(since: string, now: number = Date.now()): string {
  return formatDuration(Math.max(60_000, Math.floor((now - Date.parse(since)) / 60_000) * 60_000));
}

/** The name a sync owner goes by here: "Tú" for this person on any of their devices */
function ownerName(owner: TrackerSyncOwner, shared: SharedProject, you: string): string {
  const mine = shared.members.find((m) => m.me)?.person;
  if (owner.me || (owner.person !== null && owner.person === mine)) return you;
  return owner.personName ?? shared.members.find((m) => m.person === owner.person)?.name ?? '';
}

/**
 * One tracker's row: who syncs it from which device and since when (11.1 B), "sin noticias desde
 * hace 26 h" in the warn tone when the owner went quiet (11.3 A), or "Nadie lo sincroniza".
 */
export function TrackerOwnerRow({ owner, shared }: { owner: TrackerSyncOwner; shared: SharedProject }) {
  const { t } = useTranslation('sharedWork');
  const words = trackerWords(owner.tracker);
  const name = ownerName(owner, shared, t('board.you'));
  return (
    <li className="shared-tracker-row" data-testid="shared-tracker-row" data-tracker={owner.tracker}>
      <span className="shared-tracker-name">{words.label}</span>
      {owner.device === null ? (
        <span className="muted">{t('trackers.nobody')}</span>
      ) : (
        <span className="shared-tracker-owner">
          <RefreshCw {...ICON_SM} aria-hidden className="shared-tracker-glyph" />
          <span className="sr-only">{t('trackers.syncs')}</span>
          {owner.person && <PersonMark person={owner.person} name={name} size={18} />}
          <span className="shared-tracker-who">{name}</span>
          <span className="muted" aria-hidden>
            ·
          </span>
          {owner.me ? (
            <span className="muted">{t('trackers.thisDevice')}</span>
          ) : (
            <>
              <DeviceMark device={owner.device} name={owner.deviceName ?? ''} size={18} />
              <span>{owner.deviceName}</span>
            </>
          )}
          {owner.since && !owner.stale && <span className="muted">{t('trackers.since', { duration: syncedFor(owner.since) })}</span>}
          {owner.stale && (
            <span className="shared-tracker-stale" data-testid="shared-tracker-stale">
              <TriangleAlert {...ICON_SM} aria-hidden />
              {owner.since ? t('trackers.stale', { count: quietHours(owner.since) }) : t('trackers.staleNever')}
            </span>
          )}
        </span>
      )}
    </li>
  );
}

/** The warn line of 11.5 B: issues wait because the owner's account reached its call limit */
export function RateLimitLine({ sync, shared }: { sync: SharedTrackerSync; shared: SharedProject }) {
  const { t } = useTranslation('sharedWork');
  const count = sync.rateLimited;
  if (count <= 0) return null;
  const owner = sync.owners.find((o) => o.device !== null && !o.stale);
  const name = owner ? ownerName(owner, shared, t('board.you')) : null;
  return (
    <p className="shared-rate-line" role="status" data-testid="shared-rate-limited">
      <TriangleAlert {...ICON_SM} aria-hidden />
      <span>{name && !owner?.me ? t('trackers.rateLimitedOf', { count, name }) : t('trackers.rateLimited', { count })}</span>
    </p>
  );
}

function TrackerSyncSection({ shared }: { shared: SharedProject }) {
  const { t } = useTranslation('sharedWork');
  const { t: sharing } = useTranslation('sharing');
  const sync = useTrackerSync(shared.projectId, true);
  return (
    <SharedSection title={t('trackers.title')} testId="shared-trackers">
      {sync.isLoading ? (
        <Skeleton rows={2} height={20} />
      ) : sync.error ? (
        <p className="muted small">{sharedErrorWords(t, sharing, sync.error)}</p>
      ) : sync.data && sync.data.owners.length > 0 ? (
        <>
          <ul className="shared-tracker-list">
            {sync.data.owners.map((owner) => (
              <TrackerOwnerRow key={owner.tracker} owner={owner} shared={shared} />
            ))}
          </ul>
          <RateLimitLine sync={sync.data} shared={shared} />
        </>
      ) : (
        <p className="muted small">{t('trackers.none')}</p>
      )}
    </SharedSection>
  );
}
