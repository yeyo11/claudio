import type { HarnessPlan } from '@claudio/shared';
import { CircleSlash, FileText, GitBranch, Lock, Zap } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import { Spinner } from '@claudio/ui/components/Spinner';
import { ICON_SM } from '@claudio/ui/components/icons';
import { formatNumber } from '@claudio/ui/lib/format';
import { commitSubject, itemSubject, leftOut, LOCK_FILE, notAccepted, shortSha, tally, type Blocker } from './model';

/**
 * Step 3, branch and confirm: where the branch starts, the commit it will hold, what goes in, what is
 * left out and what still waits for an answer, and the one primary action of the screen. The branch
 * is Claudio's to name (a free name is taken when it is created), so both are read here, not edited.
 */
export function ReviewConfirm({
  plan,
  accepted,
  blockers,
  creating,
  replanning = false,
  onBack,
  onCreate,
}: {
  plan: HarnessPlan;
  accepted: ReadonlySet<string>;
  blockers: readonly Blocker[];
  creating: boolean;
  /** The plan is being made again with the latest answers: what is shown is the one before them */
  replanning?: boolean;
  onBack: () => void;
  onCreate: () => void;
}) {
  const { t } = useTranslation('harness');
  const count = tally(plan, accepted);
  const waiting = notAccepted(plan, accepted);
  const out = leftOut(plan);
  const outCount = plan.declined.length;
  const kept = plan.outcomes.filter((o) => o.attention);
  const hasLock = plan.files.some((f) => f.path === LOCK_FILE);
  const commit = shortSha(plan.base.commit);
  return (
    <div className="h-confirm" id="confirm">
      <div className="h-confirm-main">
        <div className="form-row">
          <span className="section-label">{t('review.confirm.branch')}</span>
          <div className="x-cmd h-literal">
            <GitBranch {...ICON_SM} className="h-faint" />
            <span>{plan.branch}</span>
          </div>
          <span className="small muted">
            {plan.base.branch ? (
              <Trans t={t} i18nKey="review.confirm.branchHint" values={{ branch: plan.base.branch, commit }} components={{ m: <span className="mono" /> }} />
            ) : (
              <Trans t={t} i18nKey="review.confirm.branchDetached" values={{ commit }} components={{ m: <span className="mono" /> }} />
            )}
          </span>
        </div>
        <div className="form-row">
          <span className="section-label">{t('review.confirm.commit')}</span>
          <div className="x-cmd h-literal">{commitSubject(plan)}</div>
        </div>
        <div className="h-confirm-actions">
          <button type="button" className="btn btn-primary btn-tall" disabled={blockers.length > 0 || creating || replanning} onClick={onCreate}>
            {creating ? <Spinner /> : <GitBranch {...ICON_SM} />}
            {creating ? t('review.confirm.creating') : t('review.confirm.create')}
          </button>
          <button type="button" className="btn btn-quiet btn-tall" disabled={creating} onClick={onBack}>
            {t('review.confirm.back')}
          </button>
        </div>
        {replanning && <span className="small muted" role="status">{t('review.confirm.replanning')}</span>}
        {blockers.length > 0 && (
          <ul className="h-blockers" aria-live="polite">
            {blockers.map((blocker) => (
              <li key={blocker.kind} className="small">
                {t(`review.confirm.blocked.${blocker.kind}`, { count: blocker.count, n: formatNumber(blocker.count) })}
              </li>
            ))}
          </ul>
        )}
        <span className="small muted">
          <Trans t={t} i18nKey="review.confirm.replan" values={{ hash: plan.planHash.replace(/^sha256:/, '').slice(0, 8) }} components={{ m: <span className="mono" /> }} />
        </span>
      </div>
      <aside className="h-confirm-aside" aria-label={t('review.confirm.entering')}>
        <span className="section-label">{t('review.confirm.entering')}</span>
        <div className="h-facts">
          <span className="h-fact">
            <FileText {...ICON_SM} className="h-faint" />
            {t('review.confirm.files', { count: plan.files.length, n: formatNumber(plan.files.length) })}
          </span>
          {count.asked > 0 && (
            <span className="h-fact">
              <Zap {...ICON_SM} className="h-faint" />
              {t('review.confirm.accepted', { done: formatNumber(count.accepted), total: formatNumber(count.asked) })}
            </span>
          )}
          {outCount > 0 && (
            <span className="h-fact">
              <CircleSlash {...ICON_SM} className="h-faint" />
              {t('review.confirm.leftOutFact', { count: outCount, n: formatNumber(outCount) })}
            </span>
          )}
          {hasLock && (
            <span className="h-fact">
              <Lock {...ICON_SM} className="h-faint" />
              <span>
                <Trans t={t} i18nKey="review.confirm.lock" values={{ file: LOCK_FILE }} components={{ m: <span className="mono" /> }} />
              </span>
            </span>
          )}
        </div>
        {/* What stays out of the branch, per declined item, made again with every answer */}
        <span className="section-label">{t('review.confirm.leftOut', { n: formatNumber(outCount) })}</span>
        <ul className="h-list h-left-out" aria-live="polite">
          {out.length === 0 ? (
            <li>{t('review.confirm.nothingLeftOut')}</li>
          ) : (
            out.map((entry) => (
              <li key={entry.item?.id ?? 'together'}>
                {entry.item ? (
                  <>
                    <span className="mono">{itemSubject(entry.item)}</span>
                    {entry.item.reason === 'declined-earlier' && <span className="muted"> · {t('review.confirm.declinedEarlier')}</span>}
                  </>
                ) : (
                  <span>{t('review.confirm.leftTogether')}</span>
                )}
                {entry.with.length > 0 && (
                  <>
                    {entry.item && <span className="muted"> · {t('review.confirm.takes', { count: entry.with.length })}</span>}
                    <ul className="h-list">
                      {entry.with.map((d) => (
                        <li key={d.id} className="mono">
                          {itemSubject(d)}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </li>
            ))
          )}
        </ul>
        <span className="section-label">{t('review.confirm.waiting', { n: formatNumber(waiting.length) })}</span>
        <ul className="h-list">
          {waiting.length === 0 ? (
            <li>{t('review.confirm.nothingWaiting')}</li>
          ) : (
            waiting.map((item) => (
              <li key={item.id} className="mono">
                {itemSubject(item)}
              </li>
            ))
          )}
        </ul>
        {kept.length > 0 && (
          <>
            <span className="section-label">{t('review.confirm.kept', { n: formatNumber(kept.length) })}</span>
            <ul className="h-list">
              {kept.map((outcome) => (
                <li key={outcome.claim}>
                  <span className="mono">{outcome.path}</span> <span className="muted">{outcome.detail}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </aside>
    </div>
  );
}
