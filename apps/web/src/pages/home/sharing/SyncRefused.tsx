import type { TrackerId } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ICON_SM } from '@claudio/ui/components/icons';
import { sharingApi, sharingKeys, useTrackerSync } from '../../../lib/api/sharing';
import { trackerWords } from '../../../lib/trackers';
import { sharedErrorWords } from './words';

/**
 * An import a shared project refused because another member's device syncs its tracker (decision
 * 11.2 B): who syncs it, from where, and only here the way to take the sync over. Taking it may be
 * refused too (`sync-held`: another scope or instance, which only the project's owner moves).
 */
export function SyncRefused({ projectId, tracker, onTaken, mayTake = true }: { projectId: string; tracker: TrackerId; onTaken: () => void; mayTake?: boolean }) {
  const { t } = useTranslation('sharedWork');
  const { t: sharing } = useTranslation('sharing');
  const client = useQueryClient();
  const sync = useTrackerSync(projectId, true).data;
  const owner = sync?.owners.find((o) => o.tracker === tracker && o.device !== null);
  const label = trackerWords(tracker).label;
  const take = useMutation({
    mutationFn: () => sharingApi.takeTrackerSync(projectId),
    onSuccess: (next) => {
      client.setQueryData(sharingKeys.trackers(projectId), next);
      onTaken();
    },
  });
  return (
    <div className="callout shared-sync-refused" role="alert" data-testid="shared-sync-refused">
      <Lock {...ICON_SM} aria-hidden />
      <div className="shared-sync-refused-body">
        <p>
          <b>{owner?.personName && owner.deviceName ? t('refused.title', { name: owner.personName, device: owner.deviceName }) : t('refused.titleSomeone')}</b>
        </p>
        <p className="small">{t('refused.body', { tracker: label })}</p>
        {take.error && <p className="small field-error">{sharedErrorWords(t, sharing, take.error)}</p>}
        {/* A viewer or a removed member, or the mesh off: taking the sync over is always refused then */}
        {mayTake && (
          <div>
            <button type="button" className="btn btn-small" data-testid="shared-sync-take" disabled={take.isPending} onClick={() => take.mutate()}>
              {t('refused.take')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
