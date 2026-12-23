import type { HarnessPlan, NewFromStarterResult, Project, ProjectTemplateId } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, Plus, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiRequestError, keys, useOverview, useProjects, useProjectTemplates } from '../../api';
import { starterApi } from '../../lib/api/harness-starter';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { ErrorBox, usePageTitle } from '@claudio/ui/components/ui';
import { errorMessage } from '@claudio/ui/lib/format';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { assistantPath, proposesByDefault } from '../assistant/model';
import { consentKey } from '../home/harness/model';
import { HarnessBody, HarnessMode, HarnessSuggestion } from './HarnessStep';
import { PROJECT_MODULES, sortModules } from './model';
import { ModulesOffNote } from './parts';
import { choiceFromAddress, runRequest, writeRequest } from './starter';
import { StarterReview } from './StarterReview';
import { useStarter } from './use-starter';
import '../../components/changes/changes.css';
import { stepsFor, useWizard, type Draft, type Step } from './wizard';
import { ModuleChoice, OriginFields, ProposeSwitch, Section, Summary, TemplateChoice } from './wizard-parts';

/**
 * `/projects/new`: a project from a directory on disk, a git URL or nothing (a new directory in the
 * workspace), with a template that preselects its modules and the switches to change them. A desktop
 * shows the four parts on one page with the summary beside them; a phone walks them one by one.
 * `?path=` opens it on a directory to import, as the Projects page's candidates do. A project made
 * from nothing can start from a harness's starter: its command is accepted on a switch, runs when
 * Create project is pressed, and the harness is reviewed before it is written
 * (docs/plans/harnesses.md §4.5); `?harness=` opens the step on one, as the library's detail does.
 */
export function NewProject() {
  const { t } = useTranslation(['projects', 'work', 'common', 'assistant']);
  usePageTitle(t('work:projects.newProject'));
  const narrow = useMediaQuery(NARROW);
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const templates = useProjectTemplates().data;
  const projects = useProjects(false).data;
  const system = useOverview().data?.system;
  const [draft, setDraft] = useState<Draft>(() => {
    const fromLibrary = choiceFromAddress(params);
    return {
    source: fromLibrary || params.get('source') !== 'git' ? 'local' : 'git',
    name: '',
    // A starter makes the directory itself: a path in the address would be one it cannot use
    path: fromLibrary ? '' : (params.get('path') ?? ''),
    gitUrl: '',
    prefix: null,
    template: 'software',
    // Until the templates arrive, the software template's modules: everything
    modules: [...PROJECT_MODULES],
    propose: proposesByDefault('software'),
    harnessOn: fromLibrary !== null,
    harness: fromLibrary,
    };
  });
  const [step, setStep] = useState<Step>('origin');
  // The plan the starter's command left to review, kept while the person looks back at the wizard
  const [held, setHeld] = useState<{ key: string; result: NewFromStarterResult } | null>(null);
  const [showReview, setShowReview] = useState(false);
  const written = useRef<string | null>(null);
  const [planAccepted, setPlanAccepted] = useState<ReadonlySet<string>>(() => new Set());
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const wizard = useWizard(draft, templates, projects);
  const starter = useStarter(draft, wizard, system?.workspaceDir);
  const steps = stepsFor(draft);
  // What the command and its answers were when it ran: a different name or answer is a different directory
  const starterKey = starter.active && starter.path && starter.item ? `${starter.path}|${starter.item.hash}` : null;
  const review = held && held.key === starterKey ? held.result : null;
  const choose = (id: ProjectTemplateId) => set({ template: id, modules: sortModules(templates?.find((tpl) => tpl.id === id)?.modules ?? []), propose: proposesByDefault(id) });

  const create = useMutation({
    // `made` is the starter's answer when it is not yet in `held`: the one that had no plan to review
    mutationFn: async (made?: NewFromStarterResult) => {
      const setup = { template: draft.template, modules: draft.modules };
      const folder = wizard.folder ?? wizard.name;
      let project: Project;
      try {
        if (starter.active) {
          const ran = made ?? review;
          if (!ran || !draft.harness) throw new Error(t('wizard.harness.notRun'));
          // The harness is written into the directory the command made, with the first commit; the directory is then imported like any other.
          // Written once: if the import fails, pressing Create again only imports
          if (ran.plan && written.current !== ran.path) {
            await starterApi.run(writeRequest(draft.harness, ran.path, ran.create, ran.plan, planAccepted));
            written.current = ran.path;
          }
          project = await api.importProject({ path: ran.path, ...setup });
        } else if (draft.source === 'git') {
          project = await api.createProject({ name: folder, gitUrl: draft.gitUrl.trim(), ...setup });
        } else if (draft.path.trim()) {
          project = await api.importProject({ path: draft.path.trim(), ...(draft.name.trim() ? { name: draft.name.trim() } : {}), ...setup });
        } else {
          project = await api.createProject({ name: folder, ...setup });
        }
      } catch (error) {
        // The one refusal a person can fix from here, said in their words rather than the server's
        if (wizard.folder && error instanceof ApiRequestError && /already exists/.test(errorMessage(error))) throw new Error(t('wizard.folderTaken', { folder: wizard.folder }));
        throw error;
      }
      // The directory holds what a folder name can; the project is called as the person wrote it.
      // The API derives a prefix of its own; only one the person typed is worth sending.
      const rename = project.name !== wizard.name ? wizard.name : null;
      const key = draft.prefix !== null && draft.prefix !== project.key ? draft.prefix : null;
      if (rename || key) {
        try {
          return await api.updateProject(project.id, { ...(rename ? { name: rename } : {}), ...(key ? { key } : {}) });
        } catch (error) {
          toast.error(t(key ? 'wizard.keyFailed' : 'wizard.renameFailed'), error);
        }
      }
      return project;
    },
    onSuccess: async (project) => {
      void queryClient.invalidateQueries({ queryKey: keys.projects });
      void queryClient.invalidateQueries({ queryKey: keys.chats });
      void queryClient.invalidateQueries({ queryKey: keys.overview });
      toast.success(t('wizard.created', { name: project.name }));
      if (!draft.propose) {
        navigate(`/?project=${encodeURIComponent(project.id)}`);
        return;
      }
      // The project exists whatever the assistant does: a run that cannot start still leads to its
      // page, which offers to ask again
      try {
        const run = await api.startAssistantRun(project.id, { kind: 'project' });
        queryClient.setQueryData(keys.assistantRun(run.id), run);
      } catch (error) {
        toast.error(t('assistant:wizard.startFailed'), error);
      }
      navigate(assistantPath(project.id));
    },
  });

  // The starter's command runs first, and the plan it leaves is read before anything is written or imported
  const begin = useMutation({
    mutationFn: async () => {
      if (!draft.harness || !starter.path || !starter.item || !starterKey) throw new Error(t('wizard.harness.notRun'));
      return { key: starterKey, result: await starterApi.run(runRequest(draft.harness, starter.path, starter.item)) };
    },
    onSuccess: (ran) => {
      setHeld(ran);
      setPlanAccepted(new Set());
      // A starter whose harness writes nothing has no plan to read: the project is made at once
      if (ran.result.plan) setShowReview(true);
      else create.mutate(ran.result);
    },
  });
  const press = () => {
    if (!starter.active) create.mutate(undefined);
    else if (review) setShowReview(true);
    else begin.mutate();
  };
  const createButton = (
    <button type="button" className="btn btn-primary btn-tall wizard-create" disabled={!wizard.ready || starter.blocking || create.isPending || begin.isPending} onClick={press}>
      <Plus {...ICON} />
      {begin.isPending ? t('wizard.harness.running') : create.isPending ? (draft.source === 'git' ? t('work:projects.cloning') : t('work:projects.creating')) : t('wizard.create')}
    </button>
  );
  const error = <ErrorBox error={begin.error ?? create.error} title={t('work:projects.createFailed')} />;
  const toggleItem = (item: Parameters<typeof consentKey>[0], on: boolean) =>
    setPlanAccepted((now) => {
      const next = new Set(now);
      if (on) next.add(consentKey(item));
      else next.delete(consentKey(item));
      return next;
    });

  if (showReview && review?.plan) {
    const plan: HarnessPlan = review.plan;
    return (
      <StarterReview
        harness={draft.harness?.id ?? ''}
        version={draft.harness?.version ?? null}
        path={review.path}
        plan={plan}
        accepted={planAccepted}
        onToggle={toggleItem}
        onBack={() => setShowReview(false)}
        onCreate={() => create.mutate(undefined)}
        creating={create.isPending}
        error={create.error}
        phone={narrow}
      />
    );
  }

  if (narrow) {
    const at = Math.max(0, steps.indexOf(step));
    const go = (by: number) => setStep(steps[at + by] ?? step);
    return (
      <div className="wizard wizard-phone">
        <header className="wizard-phone-head">
          <Link to="/projects" className="icon-btn" aria-label={t('wizard.close')}>
            <X {...ICON} />
          </Link>
          <div className="wizard-phone-title">
            <h1>{t('work:projects.newProject')}</h1>
            <span className="small muted ellipsis tnum">
              {t('wizard.stepOf', { n: at + 1, total: steps.length })}
              {wizard.name ? ` · ${wizard.name}` : ''}
            </span>
          </div>
        </header>
        <ol className="wizard-steps" aria-label={t('wizard.stepsLabel')}>
          {steps.map((id, i) => (
            <li key={id} className={`wizard-step ${i === at ? 'is-on' : i < at ? 'is-done' : ''}`} aria-current={i === at ? 'step' : undefined}>
              <span className="wizard-step-name">
                {i < at ? <Check {...ICON_SM} /> : <span className="tnum">{i + 1}</span>}
                {/* Five steps do not fit with their names: the bar shows numbers, and the step's heading below it says which one it is */}
                <span className={steps.length > 4 ? 'sr-only' : undefined}>{t(`wizard.steps.${id}`)}</span>
              </span>
            </li>
          ))}
        </ol>
        <div className="wizard-phone-body">
          {step === 'origin' && (
            <>
              <h2>{t('wizard.steps.origin')}</h2>
              <OriginFields draft={draft} set={set} wizard={wizard} narrow />
            </>
          )}
          {step === 'harness' && (
            <>
              <h2>{t('wizard.steps.harness')}</h2>
              <p className="muted">{t('wizard.harness.hint')}</p>
              <HarnessMode draft={draft} set={set} />
              {draft.harnessOn && <HarnessBody draft={draft} set={set} starter={starter} />}
            </>
          )}
          {step === 'template' && (
            <>
              <h2>{t('wizard.chooseTemplate')}</h2>
              <p className="muted">{t('wizard.templateHint')}</p>
              <TemplateChoice draft={draft} templates={templates} choose={choose} />
            </>
          )}
          {step === 'modules' && (
            <>
              <h2>{t('wizard.steps.modules')}</h2>
              <p className="muted">{t('wizard.modulesHintPhone', { template: t(`templates.${draft.template}.name`) })}</p>
              <ModuleChoice draft={draft} set={set} />
              <ModulesOffNote>{t('modules.offMeansShort')}</ModulesOffNote>
            </>
          )}
          {step === 'summary' && (
            <>
              <h2>{t('wizard.steps.summary')}</h2>
              <div className="card wizard-summary">
                <Summary draft={draft} wizard={wizard} onChange={() => setStep('origin')} harness={<HarnessSuggestion draft={draft} wizard={wizard} />} />
              </div>
              <ProposeSwitch draft={draft} set={set} />
              {error}
            </>
          )}
        </div>
        <footer className="wizard-phone-foot">
          {at === 0 ? (
            <Link to="/projects" className="btn btn-tall">
              {t('common:actions.cancel')}
            </Link>
          ) : (
            <button type="button" className="btn btn-tall" onClick={() => go(-1)}>
              {t('wizard.back')}
            </button>
          )}
          {step === 'summary' ? (
            createButton
          ) : (
            <button type="button" className="btn btn-primary btn-tall" disabled={step === 'origin' && !wizard.ready} onClick={() => go(1)}>
              {t('wizard.next')}
            </button>
          )}
        </footer>
      </div>
    );
  }

  return (
    <div className="wizard">
      <header className="page-header wizard-head">
        <Link to="/projects" className="btn wizard-back" aria-label={t('wizard.backToProjects')}>
          <ChevronLeft {...ICON} />
        </Link>
        <div className="page-header-text">
          <h1>{t('work:projects.newProject')}</h1>
          <div className="muted">{t('wizard.subtitle')}</div>
        </div>
      </header>
      <div className="wizard-layout">
        <div className="wizard-main">
          <Section n={1} title={t('wizard.steps.origin')}>
            <div className="card wizard-origin-card">
              <OriginFields draft={draft} set={set} wizard={wizard} narrow={false} />
            </div>
          </Section>
          {starter.applies && (
            <Section n={2} title={t('wizard.steps.harness')} hint={t('wizard.harness.hint')} aside={<HarnessMode draft={draft} set={set} />}>
              {draft.harnessOn && <HarnessBody draft={draft} set={set} starter={starter} />}
            </Section>
          )}
          <Section n={starter.applies ? 3 : 2} title={t('wizard.steps.template')} hint={t('wizard.templateHint')}>
            <TemplateChoice draft={draft} templates={templates} choose={choose} />
          </Section>
          <Section
            n={starter.applies ? 4 : 3}
            title={t('wizard.steps.modules')}
            hint={t('wizard.modulesHint')}
            aside={
              <span className="wizard-section-aside small muted">
                <ModulesOffNote>{t('modules.offMeansBrief')}</ModulesOffNote>
              </span>
            }
          >
            <ModuleChoice draft={draft} set={set} />
          </Section>
        </div>
        <aside className="card wizard-summary" aria-label={t('wizard.steps.summary')}>
          <div className="wizard-section-head">
            <span className="wizard-step-n">{starter.applies ? 5 : 4}</span>
            <h2>{t('wizard.steps.summary')}</h2>
          </div>
          <Summary draft={draft} wizard={wizard} harness={<HarnessSuggestion draft={draft} wizard={wizard} />} />
          <ProposeSwitch draft={draft} set={set} />
          {error}
          <div className="wizard-summary-actions">
            {createButton}
            <Link to="/projects" className="btn btn-quiet">
              {t('common:actions.cancel')}
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
