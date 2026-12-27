import type { Orchestration } from '@claudio/shared';
import type { TFunction } from 'i18next';
import { Trans, useTranslation } from 'react-i18next';
import type { ConfirmOptions } from '@claudio/ui/components/Dialog';
import { formatDateTime } from '@claudio/ui/lib/format';
import { ActorName } from '../pages/config/security/ActorName';

/** A merge commit as the page shows one: its first eight characters, in mono where it stands alone */
const short = (sha: string): string => sha.slice(0, 8);

/**
 * The confirmation before a person accepts the integrator's resolution of a task: what was resolved,
 * that the task's work is not in the branch, and what accepting does. Not destructive: nothing is
 * removed, the branch stays as the integrator left it.
 */
export function resolutionConfirm(t: TFunction<'config'>, words: { task: string; merge: string; branch: string }): ConfirmOptions {
  return {
    title: t('detail.acceptResolutionTitle', { task: words.task }),
    // One paragraph: the dialog's body lays its children out as rows
    body: (
      <p>
        <Trans t={t} i18nKey="detail.acceptResolutionBody" values={{ task: words.task, merge: short(words.merge), branch: words.branch }} components={{ mono: <span className="mono" /> }} />
      </p>
    ),
    confirmLabel: t('detail.acceptResolutionConfirm'),
  };
}

/**
 * The tasks the integration left out because the merge that brought each in kept none of their
 * changes, each with Accept resolution, and the resolutions a person already accepted, with who and
 * when. A correct resolution that kept the merged side reads the same as `merge -s ours`: only the
 * person who read the merge can tell, so the way out is theirs.
 */
export function DroppedResolutions({ orch, idle, pending, onAccept }: { orch: Orchestration; idle: boolean; pending: boolean; onAccept: (taskId: string) => void }) {
  const { t } = useTranslation('config');
  const integration = orch.integration;
  const dropped = integration?.droppedByResolution ?? [];
  const accepted = integration?.acceptedResolutions ?? [];
  if (!integration || (dropped.length === 0 && accepted.length === 0)) return null;
  const nameOf = (taskId: string) => orch.tasks.find((task) => task.id === taskId)?.name ?? taskId;
  return (
    <>
      {dropped.map((d) => (
        <div key={d.taskId} className="meta">
          <span>
            <Trans t={t} i18nKey="detail.droppedResolution" values={{ task: nameOf(d.taskId), merge: short(d.merge) }} components={{ mono: <span className="mono" /> }} />
          </span>
          <button type="button" className="btn btn-small" disabled={!idle || pending} onClick={() => onAccept(d.taskId)}>
            {t('detail.acceptResolution')}
          </button>
        </div>
      ))}
      {accepted.map((a) => (
        <p key={`${a.taskId}-${a.merge}`} className="muted small">
          {/* Who, as the audit words it: a known actor in the reader's language, an id in mono */}
          <Trans t={t} i18nKey="detail.resolutionAccepted" values={{ task: nameOf(a.taskId), at: formatDateTime(a.at) }} components={{ who: <ActorName actor={a.by} /> }} />
        </p>
      ))}
    </>
  );
}
