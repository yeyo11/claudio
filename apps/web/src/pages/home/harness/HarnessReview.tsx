import type { HarnessExecutableItem, HarnessOperationResult, HarnessPlan, HarnessResolution, Project } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, ChevronRight, GitBranch, ShieldCheck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ApiRequestError, useProjects } from '../../../api';
import { useOwnPhoneHeader, PhoneHeader } from '../../../components/shell/PhoneHeader';
import { harnessApi, harnessKeys, useHarnessCatalog, useHarnessLibraries, useHarnessPlan } from '../../../lib/api/harnesses';
import { telemetry } from '../../../lib/telemetry';
import '../../../components/changes/changes.css';
import { WaitingNotice } from '../../harnesses/WaitingNotice';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { Empty, ErrorBox, Skeleton, Tag, usePageTitle } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import {
  asReviewStep,
  blockers,
  consentsFor,
  declinedList,
  harnessName,
  harnessTabPath,
  libraryName,
  parseReview,
  planRequest,
  planTotals,
  ROOT_TARGET,
  tally,
  withAnswer,
  withResolution,
  type ItemAnswer,
  type ReviewRequest,
  type Tally,
  type ReviewStep,
} from './model';
import { ReviewAnswers } from './ReviewAnswers';
import { ReviewConfirm } from './ReviewConfirm';
import { ReviewFiles } from './ReviewFiles';
import { ReviewRuns } from './ReviewRuns';

/** The refusals of the harness routes that have words of their own; the rest say what the server said */
const CODES: ReadonlySet<string> = new Set(['plan-changed', 'plan-unknown', 'consent-missing', 'busy', 'not-git', 'no-commit', 'library-unreachable', 'engine-unavailable']);

function ErrorNote({ error }: { error: unknown }) {
  const { t } = useTranslation('harness');
  if (error instanceof ApiRequestError && error.code && CODES.has(error.code)) {
    return (
      <div className="alert alert-bad" role="alert">
        <div className="alert-body">{t(`review.error.${error.code as 'busy'}`)}</div>
      </div>
    );
  }
  return <ErrorBox error={error} />;
}

/**
 * The apply review (docs/plans/harnesses.md §10.3), a page of its own in three steps like a pull
 * request: what changes, what runs and what it touches, branch and confirm. Nothing is written while
 * it is open; Create branch is the one action that writes, and it writes a branch, never the working
 * copy. Where it stands is in the address (`?step=`, `?file=`), so a reload keeps the place.
 */
export function HarnessReviewPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const projects = useProjects(false);
  const project = projects.data?.find((p) => p.id === id);
  const review = useMemo(() => parseReview(params), [params]);
  const { t } = useTranslation('harness');
  usePageTitle(review ? `${t(`review.verb.${review.op}`)} ${harnessName(review.harness)}` : t('review.invalid'));

  if (!review)
    return (
      <Empty title={t('review.invalid')} icon={GitBranch} action={<Link to={harnessTabPath(id)} className="btn">{t('review.back')}</Link>}>
        {t('review.invalidHint')}
      </Empty>
    );
  if (projects.error) return <ErrorBox error={projects.error} />;
  if (!project) return <Skeleton rows={6} height={18} />;
  return <HarnessReview project={project} review={review} />;
}

function HarnessReview({ project, review }: { project: Project; review: ReviewRequest }) {
  const { t } = useTranslation('harness');
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const phone = useOwnPhoneHeader();
  const [resolutions, setResolutions] = useState<HarnessResolution[]>([]);
  // One answer per item: accepted at the hash shown, or declined by id (the engine leaves it out, with what only exists for it)
  const [answers, setAnswers] = useState<{ accepted: ReadonlySet<string>; declined: ReadonlySet<string> }>(() => ({ accepted: new Set(), declined: new Set() }));
  const { accepted, declined } = answers;
  const [result, setResult] = useState<HarnessOperationResult | null>(null);
  const [stale, setStale] = useState(false);

  // A decline is part of the request: the plan is made again without it, so the files, the items and the hash are what will be written
  const planned = useHarnessPlan(project.id, planRequest(review, resolutions, declined));
  const plan = planned.data;
  const replanning = planned.isPlaceholderData || planned.isFetching;
  const step = asReviewStep(params.get('step'));
  const file = params.get('file');
  const go = (next: Partial<{ step: ReviewStep; file: string | null }>) => {
    const query = new URLSearchParams(params);
    if (next.step !== undefined) {
      if (next.step === 1) query.delete('step');
      else query.set('step', String(next.step));
    }
    if (next.file !== undefined) {
      if (next.file === null) query.delete('file');
      else query.set('file', next.file);
    }
    setParams(query, { replace: true });
  };

  const execute = useMutation({
    mutationFn: (current: HarnessPlan) => harnessApi.execute(project.id, { planHash: current.planHash, consents: consentsFor(current, accepted), resolutions, declined: declinedList(declined) }),
    onSuccess: (done, current) => {
      // Counted here: the call that writes an apply is also the one that writes an update or a removal
      if (current.op === 'apply' && done.written) telemetry.count('feature.harness-apply');
      setResult(done);
      void queryClient.invalidateQueries({ queryKey: harnessKeys.project(project.id) });
    },
    onError: (error) => {
      // A plan the server no longer holds, or that its project moved under: ask for a new one and read it again
      if (error instanceof ApiRequestError && (error.code === 'plan-changed' || error.code === 'plan-unknown')) {
        setStale(true);
        void planned.refetch();
      }
    },
  });

  const answer = (item: HarnessExecutableItem, next: ItemAnswer) => setAnswers((held) => withAnswer(held, item, next));
  const toggle = (item: HarnessExecutableItem, on: boolean) => answer(item, on ? 'accept' : 'decline');
  const resolve = (resolution: HarnessResolution) => setResolutions((held) => withResolution(held, resolution));

  const library = useLibraryOf(review.harness);
  // The engine only logs that a waiting version was named: the review is where the person has to see it
  const catalog = useHarnessCatalog();
  const waiting = catalog.data?.harnesses.find((h) => h.id === review.harness)?.versions.find((v) => v.version === review.version && v.state === 'waiting') ?? null;
  const stepOf = plan?.steps.find((s) => s.harness === review.harness && s.target === review.target) ?? plan?.steps[0];
  const name = harnessName(review.harness);
  const back = harnessTabPath(project.id);

  const head = (
    <ReviewHead
      project={project}
      review={review}
      plan={plan}
      from={stepOf?.from ?? null}
      to={stepOf?.to ?? null}
      reviewed={library?.public === true}
      libraryText={library ? libraryName(library) : null}
      step={step}
      onStep={(next) => go({ step: next })}
      tallyText={plan ? tally(plan, accepted) : null}
      back={back}
      phone={phone}
      name={name}
      hideSteps={result !== null}
    />
  );

  let body;
  if (result) body = <ReviewDone result={result} plan={plan} back={back} />;
  else if (planned.error && !plan) {
    body = (
      <div className="h-review-state">
        <ErrorNote error={planned.error} />
        <button type="button" className="btn" onClick={() => void planned.refetch()}>
          {t('page.retry')}
        </button>
      </div>
    );
  } else if (!plan) {
    body = (
      <div className="h-review-state" role="status">
        <Skeleton rows={6} height={16} />
        <span className="small muted">{t('review.planning')}</span>
      </div>
    );
  } else {
    const stops = plan.steps.filter((s) => s.stop !== null);
    body = (
      <>
        {(waiting || stale || stops.length > 0 || execute.error) && (
          <div className="h-review-notes">
            {waiting && <WaitingNotice version={waiting} />}
            {stale && (
              <div className="alert alert-warn" role="status">
                <div className="alert-body">{t('review.stale')}</div>
              </div>
            )}
            {stops.map((s) => (
              <div key={`${s.harness}:${s.target}`} className="alert alert-bad" role="alert">
                <div className="alert-body">
                  <span className="mono">{harnessName(s.harness)}</span> · {t('review.stepStops', { reason: s.stop })}
                </div>
              </div>
            ))}
            {execute.error && !stale && <ErrorNote error={execute.error} />}
          </div>
        )}
        {step === 1 && (
          <>
            <ReviewAnswers plan={plan} resolutions={resolutions} onResolve={resolve} busy={planned.isPlaceholderData} />
            <ReviewFiles plan={plan} current={file} onSelect={(path) => go({ file: path })} phone={phone} onNext={() => go({ step: 2, file: null })} stale={planned.isPlaceholderData} />
          </>
        )}
        {step === 2 && (
          <ReviewRuns plan={plan} accepted={accepted} onToggle={toggle} answering={{ declined, onAnswer: answer }} stale={replanning} onBack={() => go({ step: 1 })} onNext={() => go({ step: 3 })} />
        )}
        {step === 3 && (
          <ReviewConfirm
            plan={plan}
            accepted={accepted}
            blockers={blockers(plan, accepted)}
            creating={execute.isPending}
            replanning={replanning}
            onBack={() => go({ step: 2 })}
            onCreate={() => {
              setStale(false);
              execute.mutate(plan);
            }}
          />
        )}
      </>
    );
  }

  return (
    <div className="changes-review harness-review" data-step={step}>
      {head}
      <div className="h-review-body" role="region" aria-label={t(`review.steps.${step === 1 ? 'changes' : step === 2 ? 'runs' : 'confirm'}`)} tabIndex={0}>
        {body}
      </div>
      {phone && plan && !result && step !== 3 && (
        <footer className="h-foot">
          {step > 1 && (
            <button type="button" className="btn btn-quiet btn-tall" onClick={() => go({ step: (step - 1) as ReviewStep })}>
              {t('review.confirm.back')}
            </button>
          )}
          <button type="button" className="btn btn-tall h-foot-next" onClick={() => go({ step: step === 1 ? 2 : 3 })}>
            {step === 1 ? t('review.diff.next') : t('review.runs.next')}
            <ChevronRight {...ICON_SM} />
          </button>
        </footer>
      )}
    </div>
  );
}

/** The library an application's harness comes from: the catalogue says where, the settings whether it is the public one */
function useLibraryOf(harness: string) {
  const catalog = useHarnessCatalog();
  const libraries = useHarnessLibraries();
  const url = catalog.data?.harnesses.find((h) => h.id === harness)?.libraryUrl;
  return url ? libraries.data?.libraries.find((l) => l.url === url) : undefined;
}

function ReviewHead({
  project,
  review,
  plan,
  from,
  to,
  reviewed,
  libraryText,
  step,
  onStep,
  tallyText,
  back,
  phone,
  name,
  hideSteps,
}: {
  project: Project;
  review: ReviewRequest;
  plan: HarnessPlan | undefined;
  from: string | null;
  to: string | null;
  reviewed: boolean;
  libraryText: string | null;
  step: ReviewStep;
  onStep: (step: ReviewStep) => void;
  tallyText: Tally | null;
  back: string;
  phone: boolean;
  name: string;
  hideSteps: boolean;
}) {
  const { t } = useTranslation('harness');
  const totals = plan ? planTotals(plan) : null;
  const where = review.target === ROOT_TARGET ? t('review.whereRoot', { project: project.name }) : t('review.where', { target: review.target, project: project.name });
  const versions = from || to ? [from, to] : null;
  const steps: { id: ReviewStep; label: string; sub: string | null }[] = [
    { id: 1, label: phone ? t('review.steps.changes') : t('review.steps.changes'), sub: totals ? t('review.steps.files', { count: totals.files, n: formatNumber(totals.files) }) : null },
    {
      id: 2,
      label: phone ? t('review.steps.runsShort') : t('review.steps.runs'),
      sub: tallyText && tallyText.asked > 0 ? t('review.steps.answered', { done: formatNumber(tallyText.accepted + tallyText.declined), total: formatNumber(tallyText.asked) }) : null,
    },
    { id: 3, label: phone ? t('review.steps.confirmShort') : t('review.steps.confirm'), sub: null },
  ];
  const strip = !hideSteps && (
    <ol className="h-steps" aria-label={t('review.steps.label')}>
      {steps.map((s) => (
        <li key={s.id}>
          <button type="button" className={`h-step${s.id === step ? ' on' : ''}${s.id < step ? ' done' : ''}`} aria-current={s.id === step ? 'step' : undefined} onClick={() => onStep(s.id)}>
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

  if (phone)
    return (
      <>
        <PhoneHeader
          className="project-phone-head"
          title={t(`review.phoneTitle.${review.op}`)}
          subtitle={`${name}${versions ? ` ${versions.join(' → ')}` : ''} · ${review.target === ROOT_TARGET ? project.name : review.target}`}
          back={{ label: t('review.back'), fallback: back }}
        />
        <div className="h-steps-wrap">{strip}</div>
      </>
    );
  return (
    <header className="changes-head harness-head">
      <div className="changes-head-row">
        <Link to={back} className="icon-btn" aria-label={t('review.back')}>
          <ChevronLeft {...ICON} />
        </Link>
        <div className="changes-head-text">
          <div className="changes-title-row">
            <h1 className="changes-title">
              {t(`review.verb.${review.op}`)} <span className="mono">{name}</span>
            </h1>
            {versions && (
              <span className="h-ver h-ver-lg">
                {from ?? ''} <span className="h-arrow">→</span> {to ?? ''}
              </span>
            )}
            {reviewed && (
              <span className="trust rev">
                <ShieldCheck {...ICON_SM} />
                {t('review.reviewed')}
              </span>
            )}
          </div>
          <span className="changes-meta h-meta">
            {where}
            {libraryText && ` · ${t('review.from', { library: libraryText })}`}
            {totals && (
              <>
                {' · '}
                {t('review.steps.files', { count: totals.files, n: formatNumber(totals.files) })}{' '}
                <span className="changes-counts">
                  <span className="is-add">+{formatNumber(totals.additions)}</span> <span className="is-del">−{formatNumber(totals.deletions)}</span>
                </span>
              </>
            )}
            {' · '}
            {t('review.safety')}
          </span>
        </div>
      </div>
      {strip}
    </header>
  );
}

function ReviewDone({ result, plan, back }: { result: HarnessOperationResult; plan: HarnessPlan | undefined; back: string }) {
  const { t } = useTranslation('harness');
  const base = plan?.base.branch ?? null;
  return (
    <div className="h-done" id="created">
      {result.written ? (
        <>
          <div className="h-done-line">
            <Tag tone="ok">{t('review.done.title')}</Tag>
            <span className="mono">{result.branch}</span>
            <span className="small muted tnum">
              {t('review.done.commit')}
              {result.commit && (
                <>
                  {' · '}
                  <span className="mono">{result.commit.slice(0, 7)}</span>
                </>
              )}
            </span>
          </div>
          <p className="small">{base ? t('review.done.safe', { branch: base }) : t('review.done.safeDetached')}</p>
          {result.stat && <pre className="x-cmd h-gitout">{result.stat}</pre>}
        </>
      ) : (
        <p>{t('review.done.nothing')}</p>
      )}
      {result.scripts.length > 0 && (
        <div className="h-done-group">
          <span className="section-label">{t('review.done.scripts')}</span>
          <ul className="h-list">
            {result.scripts.map((run) => (
              <li key={run.id}>
                {run.timedOut ? t('review.done.scriptTimedOut', { id: run.id }) : t('review.done.script', { id: run.id, code: run.code ?? '—' })}
                {run.output && <pre className="x-cmd h-gitout">{run.output}</pre>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.unreviewed.length > 0 && (
        <div className="alert alert-warn" role="status">
          <div className="alert-body">
            {t('review.done.unreviewed', { count: result.unreviewed.length, n: formatNumber(result.unreviewed.length) })}
            <ul className="h-list">
              {result.unreviewed.map((path) => (
                <li key={path} className="mono">
                  {path}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {result.kept.length > 0 && (
        <div className="h-done-group">
          <span className="section-label">{t('review.done.kept')}</span>
          <ul className="h-list">
            {result.kept.map((outcome) => (
              <li key={outcome.claim}>
                <span className="mono">{outcome.path}</span> <span className="muted">{outcome.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="h-done-actions">
        <Link to={back} className="btn">
          {t('review.back')}
        </Link>
      </div>
    </div>
  );
}
