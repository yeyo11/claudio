import type { HarnessExecutableItem, HarnessPlan } from '@claudio/shared';
import { Check, ChevronLeft, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Spinner } from '@claudio/ui/components/Spinner';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { ErrorBox } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { blockers, harnessName, planTotals, tally } from '../home/harness/model';
import { ReviewFiles } from '../home/harness/ReviewFiles';
import { ReviewRuns } from '../home/harness/ReviewRuns';

type StarterStep = 1 | 2;

/**
 * The apply over what the starter's command made, read before the project exists (the second stage
 * of `POST /projects/new-from-starter`). It is the review of a harness in two steps, what is written
 * and what runs, because there is no branch to name: the harness goes into the new directory with its
 * first commit. Create project is the one action that writes the harness and imports the project.
 */
export function StarterReview({
  harness,
  version,
  path,
  plan,
  accepted,
  onToggle,
  onBack,
  onCreate,
  creating,
  error,
  phone,
}: {
  harness: string;
  version: string | null;
  path: string;
  plan: HarnessPlan;
  accepted: ReadonlySet<string>;
  onToggle: (item: HarnessExecutableItem, on: boolean) => void;
  onBack: () => void;
  onCreate: () => void;
  creating: boolean;
  error: unknown;
  phone: boolean;
}) {
  const { t } = useTranslation(['projects', 'harness', 'work']);
  const [step, setStep] = useState<StarterStep>(1);
  const [file, setFile] = useState<string | null>(null);
  const totals = planTotals(plan);
  const count = tally(plan, accepted);
  const stops = blockers(plan, accepted);
  const name = harnessName(harness);
  const steps: { id: StarterStep; label: string; sub: string | null }[] = [
    { id: 1, label: t('projects:wizard.harness.review.writes'), sub: t('harness:review.steps.files', { count: totals.files, n: formatNumber(totals.files) }) },
    { id: 2, label: phone ? t('harness:review.steps.runsShort') : t('harness:review.steps.runs'), sub: count.asked > 0 ? t('harness:review.steps.accepted', { done: formatNumber(count.accepted), total: formatNumber(count.asked) }) : null },
  ];
  const strip = (
    <ol className="h-steps" aria-label={t('harness:review.steps.label')}>
      {steps.map((s) => (
        <li key={s.id}>
          <button type="button" className={`h-step${s.id === step ? ' on' : ''}${s.id < step ? ' done' : ''}`} aria-current={s.id === step ? 'step' : undefined} onClick={() => setStep(s.id)}>
            <span className="lbl">
              <span className="n">{s.id < step ? <Check size={11} strokeWidth={2.4} aria-hidden /> : s.id}</span>
              {s.label}
              {s.sub && !phone && <span className="sub">{s.sub}</span>}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );

  const create = (
    <div className="wizard-starter-confirm">
      <button type="button" className="btn btn-primary btn-tall" disabled={stops.length > 0 || creating} onClick={onCreate}>
        {creating ? <Spinner /> : <Plus {...ICON_SM} />}
        {creating ? t('work:projects.creating') : t('projects:wizard.create')}
      </button>
      {/* Two lines of room either way, so answering the last item moves nothing */}
      <div className="wizard-starter-state" aria-live="polite">
        {stops.length > 0 ? (
          <ul className="h-blockers">
            {stops.map((blocker) => (
              <li key={blocker.kind} className="small">
                {/* A starter's items can only be accepted, so its wait is worded for accepting */}
                {t(`harness:review.confirm.blocked.${blocker.kind === 'not-answered' ? 'not-accepted' : blocker.kind}`, { count: blocker.count, n: formatNumber(blocker.count) })}
              </li>
            ))}
          </ul>
        ) : (
          <span className="small muted">{t('projects:wizard.harness.review.ready')}</span>
        )}
      </div>
    </div>
  );

  const body = (
    <>
      {error !== null && error !== undefined && (
        <div className="h-review-notes">
          <ErrorBox error={error} title={t('work:projects.createFailed')} />
        </div>
      )}
      {step === 1 ? (
        <ReviewFiles plan={plan} current={file} onSelect={setFile} phone={phone} onNext={() => setStep(2)} stale={false} />
      ) : (
        <>
          <ReviewRuns plan={plan} accepted={accepted} onToggle={onToggle} onBack={() => setStep(1)} onNext={() => undefined} confirm={create} starter />
          <p className="small muted wizard-starter-note">{t('projects:wizard.harness.review.note')}</p>
        </>
      )}
    </>
  );

  return (
    <div className="changes-review harness-review wizard-starter-review" data-step={step}>
      {phone ? (
        <header className="wizard-phone-head">
          <button type="button" className="icon-btn" aria-label={t('projects:wizard.harness.review.back')} onClick={onBack}>
            <X {...ICON} />
          </button>
          <div className="wizard-phone-title">
            <h1>
              <Trans t={t} i18nKey="projects:wizard.harness.review.title" values={{ name }} components={{ m: <span className="mono" /> }} />
            </h1>
            <span className="small muted ellipsis">{version ?? ''}</span>
          </div>
        </header>
      ) : (
        <header className="changes-head harness-head">
          <div className="changes-head-row">
            <button type="button" className="icon-btn" aria-label={t('projects:wizard.harness.review.back')} onClick={onBack}>
              <ChevronLeft {...ICON} />
            </button>
            <div className="changes-head-text">
              <div className="changes-title-row">
                <h1 className="changes-title">
                  <Trans t={t} i18nKey="projects:wizard.harness.review.title" values={{ name }} components={{ m: <span className="mono" /> }} />
                </h1>
                {version && <span className="h-ver h-ver-lg">{version}</span>}
              </div>
              <span className="changes-meta h-meta">
                <span className="mono">{path}</span>
                {' · '}
                {t('harness:review.steps.files', { count: totals.files, n: formatNumber(totals.files) })}{' '}
                <span className="changes-counts">
                  {totals.additions > 0 && <span className="is-add">+{formatNumber(totals.additions)}</span>} {totals.deletions > 0 && <span className="is-del">−{formatNumber(totals.deletions)}</span>}
                </span>
              </span>
            </div>
          </div>
          {strip}
        </header>
      )}
      {phone && <div className="h-steps-wrap">{strip}</div>}
      <div className="h-review-body" role="region" aria-label={step === 1 ? t('projects:wizard.harness.review.writes') : t('harness:review.steps.runs')} tabIndex={0}>
        {body}
      </div>
    </div>
  );
}
