import type { HarnessDetail, HarnessParam } from '@claudio/shared';
import { Layers, ListChecks } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { NumberInput, Select, Switch } from '@claudio/ui/components/controls';
import { ICON_SM } from '@claudio/ui/components/icons';
import { ErrorBox, Segmented, Skeleton } from '@claudio/ui/components/ui';
import { ApiRequestError } from '../../api';
import { useHarnessCatalog, useHarnessDetail } from '../../lib/api/harness-library';
import { useRepositoryHarnesses, useStarterOptions, type StarterOption } from '../../lib/api/harness-starter';
import { harnessName } from '../home/harness/model';
import { Item } from '../home/harness/ReviewRuns';
import { TrustMark } from '../harnesses/Library';
import { HARNESSES_PATH } from '../harnesses/model';
import { WaitingNotice } from '../harnesses/WaitingNotice';
import { harnessParts, paramValue, startsFromNothing, withParam, type StarterChoice } from './starter';
import type { Starter } from './use-starter';
import type { Draft, Wizard } from './wizard';
import { SummaryRow } from './wizard-parts';

/** "Without a harness / With a harness": the step's one switch, in the section's heading row on a desktop */
export function HarnessMode({ draft, set }: { draft: Draft; set: (patch: Partial<Draft>) => void }) {
  const { t } = useTranslation('projects');
  return (
    <Segmented
      label={t('wizard.harness.mode')}
      value={draft.harnessOn ? 'on' : 'off'}
      onChange={(mode) => set({ harnessOn: mode === 'on' })}
      options={[
        { value: 'off', label: t('wizard.harness.without') },
        { value: 'on', label: t('wizard.harness.with') },
      ]}
    />
  );
}

/** One parameter of the harness, drawn by its type; an answer equal to the default is not sent */
function ParamField({ param, choice, onChange }: { param: HarnessParam; choice: StarterChoice; onChange: (choice: StarterChoice) => void }) {
  const value = paramValue(param, choice.params);
  const answer = (next: string | number | boolean) => onChange({ ...choice, params: withParam(choice.params, param, next) });
  let control;
  if (param.type === 'boolean') {
    control = <Switch checked={value === true} onChange={answer} aria-label={param.description || param.name} className="check" />;
  } else if (param.type === 'enum') {
    control = <Select aria-label={param.description || param.name} value={String(value ?? '')} onChange={answer} options={param.values.map((v) => ({ value: v, label: v }))} />;
  } else if (param.type === 'integer') {
    control = <NumberInput aria-label={param.description || param.name} value={typeof value === 'number' ? value : undefined} onChange={(n) => n !== undefined && answer(n)} />;
  } else {
    control = <input aria-label={param.description || param.name} value={String(value ?? '')} onChange={(e) => answer(e.target.value)} />;
  }
  return (
    <div className="form-row wizard-harness-param">
      <span className="section-label">{param.description || param.name}</span>
      {control}
      {param.description && <span className="form-hint mono">{param.name}</span>}
    </div>
  );
}

function Picker({ options, loading, current, onPick }: { options: StarterOption[]; loading: boolean; current: string | null; onPick: (option: StarterOption) => void }) {
  const { t } = useTranslation('projects');
  if (loading) return <Skeleton rows={3} height={52} />;
  if (options.length === 0) {
    return (
      <p className="small muted">
        <Trans t={t} i18nKey="wizard.harness.noStarters" components={{ library: <Link to={HARNESSES_PATH} className="link" /> }} />
      </p>
    );
  }
  return (
    <div className="wizard-harness-list" role="radiogroup" aria-label={t('wizard.harness.pick')}>
      {options.map(({ summary, detail }) => (
        <button key={summary.id} type="button" role="radio" aria-checked={summary.id === current} className={`wizard-harness-option${summary.id === current ? ' is-on' : ''}`} onClick={() => onPick({ summary, detail })}>
          <span className="wizard-harness-line">
            <span className="mono">{summary.name}</span>
            <span className="h-ver">{summary.latest}</span>
            <TrustMark isPublicLibrary={summary.namespace === 'public'} />
          </span>
          <span className="small muted">{summary.summary}</span>
        </button>
      ))}
    </div>
  );
}

function Checks({ detail }: { detail: HarnessDetail }) {
  const { t } = useTranslation('projects');
  if (detail.checks.length === 0) return null;
  return (
    <div className="wizard-harness-checks">
      <span className="section-label">
        <ListChecks {...ICON_SM} /> {t('wizard.harness.checks')}
      </span>
      <ul className="h-list">
        {detail.checks.map((check) => (
          <li key={`${check.part}:${check.name}`}>
            <span className="mono">{check.command}</span>
          </li>
        ))}
      </ul>
      <span className="small muted">{t('wizard.harness.checksHint')}</span>
    </div>
  );
}

/**
 * The step "With a harness" (DesktopHarnessNewProject): the harness the project starts from, its
 * answers, and the starter's command as an item of its own with a switch. Nothing runs until
 * Create project, and Create waits for that switch.
 */
export function HarnessBody({ draft, set, starter }: { draft: Draft; set: (patch: Partial<Draft>) => void; starter: Starter }) {
  const { t } = useTranslation('projects');
  const [changing, setChanging] = useState(false);
  const { options, loading } = useStarterOptions(true);
  const choice = draft.harness;
  const parts = choice ? harnessParts(choice.id) : null;
  const detail = useHarnessDetail(parts?.namespace ?? '', parts?.name ?? '', choice?.version ?? undefined);
  const picking = choice === null || changing;
  const pick = ({ summary }: StarterOption) => {
    set({ harness: { id: summary.id, version: null, params: {} } });
    setChanging(false);
  };
  const data = detail.data;
  // Only a version named by the library's own link can be one that waits: the picker lists offered ones
  const waiting = data?.versions.find((v) => v.version === data.version && v.state === 'waiting') ?? null;
  const taken = starter.error instanceof ApiRequestError && starter.error.code === 'refused';

  return (
    <div className="wizard-harness">
      {choice && (
        <div className="wizard-harness-chosen">
          <span className="h-ico" aria-hidden>
            <Layers {...ICON_SM} />
          </span>
          <span className="wizard-harness-main">
            <span className="wizard-harness-line">
              <span className="mono">{harnessName(choice.id)}</span>
              <span className="h-ver">{data?.version ?? choice.version ?? ''}</span>
              <TrustMark isPublicLibrary={harnessParts(choice.id).namespace === 'public'} />
            </span>
            <span className="small muted">{data?.summary ?? ''}</span>
          </span>
          <button type="button" className="btn btn-small" aria-pressed={changing} onClick={() => setChanging((on) => !on)}>
            {t('wizard.harness.change')}
          </button>
        </div>
      )}
      {waiting && <WaitingNotice version={waiting} />}
      {picking && <Picker options={options} loading={loading} current={choice?.id ?? null} onPick={pick} />}
      {choice && detail.isError && <ErrorBox error={detail.error} title={t('wizard.harness.loadFailed')} />}
      {choice && data && !data.starter && <p className="field-error" role="alert">{t('wizard.harness.notStarter', { name: harnessName(choice.id) })}</p>}
      {choice && data && data.starter && (
        <>
          {data.params.length > 0 && (
            <div className="wizard-harness-params">
              {data.params.map((param) => (
                <ParamField key={param.name} param={param} choice={choice} onChange={(next) => set({ harness: next })} />
              ))}
            </div>
          )}
          {starter.item ? (
            <Item item={starter.item} plan={null} accepted={starter.accepts} onToggle={starter.toggle} starter />
          ) : starter.stale && !starter.error ? (
            <div className="wizard-harness-stale" inert aria-busy="true">
              <Item item={starter.stale} plan={null} accepted={starter.accepts} onToggle={starter.toggle} starter />
            </div>
          ) : taken ? (
            <p className="field-error" role="alert">{t('wizard.harness.folderTaken')}</p>
          ) : starter.error ? (
            <ErrorBox error={starter.error} title={t('wizard.harness.commandFailed')} />
          ) : starter.path === null ? (
            <div className="wizard-harness-slot small muted">{t('wizard.harness.needsName')}</div>
          ) : (
            <div className="wizard-harness-slot" role="status" aria-label={t('wizard.harness.working')}>
              <Skeleton rows={3} height={16} />
            </div>
          )}
          {/* One line either way, so accepting the command moves nothing */}
          <span className="small muted wizard-harness-why">{starter.accepted ? t('wizard.harness.consented') : t('wizard.harness.needsConsent')}</span>
          <Checks detail={data} />
        </>
      )}
    </div>
  );
}

/**
 * The summary's line about harnesses: the one the project starts from, or, for a repository that is
 * imported under a template that suggests them (`software`, `library`), the ones detection says fit.
 * A template never writes files: the line only points at the project's Harness tab (D12).
 */
export function HarnessSuggestion({ draft, wizard }: { draft: Draft; wizard: Wizard }) {
  const { t } = useTranslation('projects');
  const catalog = useHarnessCatalog();
  const chosen = startsFromNothing(draft) && draft.harnessOn ? draft.harness : null;
  const path = draft.source === 'local' ? draft.path.trim() : '';
  const suggests = chosen === null && wizard.template?.suggestsHarnesses === true && path !== '' && !!wizard.inspection?.repo;
  const found = useRepositoryHarnesses(path, suggests);
  if (chosen) {
    const latest = catalog.data?.harnesses.find((h) => h.id === chosen.id)?.latest;
    return (
      <SummaryRow label={t('wizard.harness.summary.label')}>
        <span className="wizard-harness-line">
          <span className="mono">{harnessName(chosen.id)}</span>
          {(chosen.version ?? latest) && <span className="h-ver">{chosen.version ?? latest}</span>}
        </span>
      </SummaryRow>
    );
  }
  if (!suggests || !found.data) return null;
  const applied = new Set(found.data.applications.map((a) => a.harness));
  const fits = [...new Set(found.data.targets.flatMap((target) => target.recommendations.map((r) => r.harness)))].filter((id) => !applied.has(id));
  return (
    <SummaryRow label={t('wizard.harness.summary.fitsLabel')} top>
      <span className="wizard-harness-fits">
        {fits.length > 0 ? (
          <span>
            {fits.map((id, i) => (
              <span key={id}>
                {i > 0 && ', '}
                <span className="mono">{harnessName(id)}</span>
              </span>
            ))}
          </span>
        ) : (
          <span>{t('wizard.harness.summary.none')}</span>
        )}
        <span className="small muted">{t('wizard.harness.summary.hint')}</span>
      </span>
    </SummaryRow>
  );
}
