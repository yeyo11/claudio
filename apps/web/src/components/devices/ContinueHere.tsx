import type { DeviceContinuePlace, DeviceContinuePlan } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, CircleCheck, FolderGit2, Info, TriangleAlert } from 'lucide-react';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { modeLabel } from '@claudio/chat-ui/lib/wire-words';
import { Collapsible } from '@claudio/ui/components/controls/Collapsible';
import { Select, type SelectOption } from '@claudio/ui/components/controls/Select';
import { Sheet } from '@claudio/ui/components/controls/Sheet';
import { Dialog } from '@claudio/ui/components/Dialog';
import { ICON_SM } from '@claudio/ui/components/icons';
import { Skeleton } from '@claudio/ui/components/ui';
import { formatDateTime, formatHour, formatList, formatNumber, timeAgo } from '@claudio/ui/lib/format';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { useProjects } from '../../api';
import { copiesApi, copiesKeys, useContinuePlan } from '../../lib/api/copies';
import { devicesKeys } from '../../lib/api/devices';
import { copyCode, copyCodeKey, leftBehindKind, planProject } from '../../lib/copies-model';
import { deviceHref } from '../../lib/devices-model';
import { ModelName } from '../AgentFacts';

/*
 * "Continue here" (docs/plans/chats-across-devices.md, D6 and D7; screen 3 C): what stayed behind on
 * the device that is off comes first and whole, then one sentence with where the chat opens and
 * "Change", the first message, and the mode, the model and the tokens the first answer reads again.
 * A sheet on a phone. Nothing starts until the button.
 */

/** Paths of the left-behind fold shown before "+ n more": the plan carries up to 50 */
const SHOWN_PATHS = 8;

/** The clock of a reading: the hour today, the date and hour on another day */
function readingTime(atMs: number | null): string {
  if (atMs === null) return '';
  const day = new Date(atMs).toDateString() === new Date().toDateString();
  return day ? formatHour(atMs) : formatDateTime(atMs);
}

/** Why a read or a start failed, in words: a refusal these routes name, else the action's own sentence */
export function useCopyErrorWords(): (title: string, error: unknown) => string {
  const { t } = useTranslation('devices');
  return (title, error) => {
    const code = copyCode(error);
    return code ? t('copies.reason', { what: title, reason: t(`copies.codes.${copyCodeKey(code)}`) }) : title;
  };
}

/** What stayed on the origin (D7): warn with the files in a fold, ok when nothing did, quiet when it is not known */
export function LeftBehind({ plan }: { plan: DeviceContinuePlan }) {
  const { t } = useTranslation('devices');
  const kind = leftBehindKind(plan);
  const name = plan.device.name;
  const time = readingTime(plan.leftBehind.atMs);
  const { unpushed, changed, paths } = plan.leftBehind;
  const working = plan.wasWorking ? <p className="continue-lost-working">{t('copies.continue.wasWorking', { name })}</p> : null;
  if (kind === 'left') {
    const what = formatList([
      ...(unpushed > 0 ? [t('copies.continue.commits', { count: unpushed, n: formatNumber(unpushed) })] : []),
      ...(changed > 0 ? [t('copies.continue.files', { count: changed, n: formatNumber(changed) })] : []),
    ]);
    const more = changed - Math.min(paths.length, SHOWN_PATHS);
    return (
      <div className="continue-lost is-left" data-testid="continue-left" data-kind="left">
        <TriangleAlert {...ICON_SM} className="continue-lost-icon" aria-hidden />
        <div className="continue-lost-body">
          <p>
            <strong className="continue-lost-lead">{t('copies.continue.leftLead')}</strong> {t('copies.continue.left', { what, name, time })}
          </p>
          {paths.length > 0 && (
            <Collapsible className="fold continue-lost-fold" title={t('copies.continue.seeFiles', { count: changed, n: formatNumber(changed) })}>
              <ul className="continue-lost-paths list-plain">
                {paths.slice(0, SHOWN_PATHS).map((path) => (
                  <li key={path} className="mono" title={path}>
                    {path}
                  </li>
                ))}
                {more > 0 && <li className="continue-lost-more">{t('copies.continue.moreFiles', { n: formatNumber(more) })}</li>}
              </ul>
            </Collapsible>
          )}
          {working}
        </div>
      </div>
    );
  }
  if (kind === 'nothing') {
    return (
      <div className="continue-lost is-nothing" data-testid="continue-left" data-kind="nothing">
        <CircleCheck {...ICON_SM} className="continue-lost-icon" aria-hidden />
        <div className="continue-lost-body">
          <p>
            <strong className="continue-lost-lead">{t('copies.continue.nothingLead')}</strong> {t('copies.continue.nothing', { time })}
          </p>
          {working}
        </div>
      </div>
    );
  }
  return (
    <div className="continue-lost is-unknown" data-testid="continue-left" data-kind="unknown">
      <Info {...ICON_SM} className="continue-lost-icon" aria-hidden />
      <div className="continue-lost-body">
        <p>
          <strong className="continue-lost-lead">{t('copies.continue.unknownLead')}</strong> {t('copies.continue.unknown', { name })}
        </p>
        {working}
      </div>
    </div>
  );
}

/** A chat with a repository whose repository this device lacks: the person picks another project, or imports it first */
const missingRepository = (plan: DeviceContinuePlan): boolean => plan.projects.length === 0 && (plan.branch !== null || plan.leftBehind.known);

/** The warnings the plan carries, each a line with its icon: an earlier continuation, a missing repository, a failed fetch, an older CLI */
function PlanLines({ plan, onChooseProject }: { plan: DeviceContinuePlan; onChooseProject: () => void }) {
  const { t } = useTranslation('devices');
  const lines: ReactNode[] = [];
  for (const earlier of plan.earlier) {
    const when = timeAgo(earlier.at);
    lines.push(
      <p key={`earlier:${earlier.byDevice}:${earlier.chatId}`} className="continue-line" data-testid="continue-earlier">
        <ArrowUpRight {...ICON_SM} aria-hidden />
        <span>
          {earlier.here ? t('copies.continue.earlierHere', { when }) : t('copies.continue.earlier', { name: earlier.name, when })} ·{' '}
          {earlier.here ? (
            <Link to={`/chats/${encodeURIComponent(earlier.chatId)}`}>{t('copies.continue.open')}</Link>
          ) : (
            <a href={deviceHref({ device: earlier.byDevice, self: false }, `/chats/${encodeURIComponent(earlier.chatId)}`)}>{t('copies.continue.open')}</a>
          )}
        </span>
      </p>,
    );
  }
  if (missingRepository(plan)) {
    lines.push(
      <div key="no-repo" className="continue-line is-warn" data-testid="continue-no-repo">
        <TriangleAlert {...ICON_SM} aria-hidden />
        <span>
          <strong>{t('copies.continue.noRepoLead')}</strong> {t('copies.continue.noRepo')}{' '}
          <button type="button" className="link-btn" onClick={onChooseProject}>
            {t('copies.continue.chooseProject')}
          </button>{' '}
          · <Link to="/projects/new">{t('copies.continue.importIt')}</Link>
        </span>
      </div>,
    );
  }
  if (plan.fetch && !plan.fetch.ok) {
    lines.push(
      <p key="fetch" className="continue-line is-warn" data-testid="continue-fetch-failed">
        <TriangleAlert {...ICON_SM} aria-hidden />
        <span>{t('copies.continue.fetchFailed')}</span>
      </p>,
    );
  } else if (plan.startFrom === 'default-branch' && plan.branch) {
    lines.push(
      <p key="default" className="continue-line is-warn" data-testid="continue-from-default">
        <TriangleAlert {...ICON_SM} aria-hidden />
        <span>{t('copies.continue.fromDefault', { branch: plan.branch })}</span>
      </p>,
    );
  }
  if (plan.cliNewer) {
    lines.push(
      <p key="cli" className="continue-line is-warn" data-testid="continue-cli-newer">
        <TriangleAlert {...ICON_SM} aria-hidden />
        <span>{t('copies.continue.cliNewer', { name: plan.device.name })}</span>
      </p>,
    );
  }
  return lines.length > 0 ? <div className="continue-lines">{lines}</div> : null;
}

interface Choice {
  projectId: string | null;
  place: DeviceContinuePlace;
  folder: string;
}

const mono = <span className="mono" />;
const strong = <strong />;

/** "It opens in a new worktree of claudio, from feat/login." and, under it, which repository and "Change" */
function WhereSentence({ plan, choice, projectName, onChange, changing }: { plan: DeviceContinuePlan; choice: Choice; projectName: string | null; onChange: () => void; changing: boolean }) {
  const { t } = useTranslation('devices');
  let sentence: ReactNode;
  if (choice.place === 'folder' || !projectName) {
    sentence = choice.folder.trim() ? <Trans t={t} i18nKey="copies.continue.whereFolder" values={{ folder: choice.folder.trim() }} components={{ mono }} /> : t('copies.continue.whereNone');
  } else if (choice.place === 'checkout') {
    sentence = <Trans t={t} i18nKey="copies.continue.whereCheckout" values={{ project: projectName }} components={{ strong }} />;
  } else if (plan.branch && plan.startFrom !== 'default-branch') {
    sentence = <Trans t={t} i18nKey="copies.continue.whereWorktree" values={{ project: projectName, branch: plan.branch }} components={{ strong, mono }} />;
  } else {
    sentence = <Trans t={t} i18nKey="copies.continue.whereWorktreeDefault" values={{ project: projectName }} components={{ strong }} />;
  }
  const same = choice.projectId !== null && plan.projects.some((project) => project.id === choice.projectId);
  return (
    <div className="continue-where" data-testid="continue-where">
      <FolderGit2 {...ICON_SM} className="continue-where-icon" aria-hidden />
      <div className="continue-where-body">
        <p>{sentence}</p>
        <p className="small muted">
          {same ? t('copies.continue.sameRepo', { name: plan.device.name }) : projectName ? t('copies.continue.otherProject') : null}
          {(same || projectName) && <span className="continue-where-sep"> · </span>}
          <button type="button" className="link-btn" onClick={onChange} aria-expanded={changing} data-testid="continue-change">
            {changing ? t('copies.continue.done') : t('copies.continue.change')}
          </button>
        </p>
      </div>
    </div>
  );
}

/** What is chosen once "Change" is open: the project and the place, as the plan offered them */
function ChangeFields({ plan, choice, onChoice }: { plan: DeviceContinuePlan; choice: Choice; onChoice: (next: Choice) => void }) {
  const { t } = useTranslation('devices');
  const projects = useProjects(false);
  const projectId = useId();
  const placeId = useId();
  const folderId = useId();
  // The projects holding the repository first, then every other project of this device
  const offered = plan.projects.map((project) => project.id);
  const options: SelectOption<string>[] = [
    ...plan.projects.map((project) => ({ value: project.id, label: project.name, hint: <span className="mono">{project.path}</span> })),
    ...(projects.data ?? []).filter((project) => !offered.includes(project.id)).map((project) => ({ value: project.id, label: project.name, hint: <span className="mono">{project.path}</span> })),
  ];
  const branch = plan.newBranch ?? plan.branch;
  const places: SelectOption<DeviceContinuePlace>[] = [
    ...(choice.projectId
      ? [
          {
            value: 'worktree' as const,
            label: branch ? t('copies.continue.placeWorktree', { branch }) : t('copies.continue.placeWorktreePlain'),
            hint: plan.newBranch && plan.branch && plan.newBranch !== plan.branch ? t('copies.continue.placeWorktreeRenamed', { branch: plan.newBranch }) : t('copies.continue.placeWorktreeHint'),
          },
          { value: 'checkout' as const, label: t('copies.continue.placeCheckout'), hint: t('copies.continue.placeCheckoutHint') },
        ]
      : []),
    { value: 'folder', label: t('copies.continue.placeFolder'), hint: t('copies.continue.placeFolderHint') },
  ];
  return (
    <div className="continue-change stack" data-testid="continue-change-fields">
      {options.length > 0 && (
        <div className="field">
          <label className="field-label" htmlFor={projectId}>
            {t('copies.continue.project')}
          </label>
          <Select<string>
            id={projectId}
            value={choice.projectId ?? ''}
            onChange={(value) => onChoice({ ...choice, projectId: value || null, place: value ? (choice.place === 'folder' ? 'worktree' : choice.place) : 'folder' })}
            options={options}
          />
        </div>
      )}
      <div className="field">
        <label className="field-label" htmlFor={placeId}>
          {t('copies.continue.place')}
        </label>
        <Select<DeviceContinuePlace> id={placeId} value={choice.place} onChange={(place) => onChoice({ ...choice, place, projectId: place === 'folder' ? null : choice.projectId })} options={places} />
      </div>
      {choice.place === 'folder' && (
        <div className="field">
          <label className="field-label" htmlFor={folderId}>
            {t('copies.continue.folder')}
          </label>
          <input id={folderId} className="mono" value={choice.folder} onChange={(event) => onChoice({ ...choice, folder: event.target.value })} spellCheck={false} autoComplete="off" />
        </div>
      )}
    </div>
  );
}

/** The dialog's body once the plan is here: what was left, where, the first message and what it runs with */
export function PlanForm({ plan, formId, onSubmit, error }: { plan: DeviceContinuePlan; formId: string; onSubmit: (choice: Choice, prompt: string) => void; error: ReactNode }) {
  const { t } = useTranslation('devices');
  const first = planProject(plan);
  const [choice, setChoice] = useState<Choice>({ projectId: first?.id ?? null, place: first ? plan.place : 'folder', folder: '' });
  const [changing, setChanging] = useState(false);
  const [prompt, setPrompt] = useState('');
  const projects = useProjects(false);
  const messageId = useId();
  const projectName = choice.projectId ? (plan.projects.find((p) => p.id === choice.projectId)?.name ?? projects.data?.find((p) => p.id === choice.projectId)?.name ?? null) : null;
  const tokens = plan.contextTokens;
  const model = plan.model ? <ModelName model={plan.model} /> : <>{t('copies.continue.defaultModel')}</>;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit(choice, prompt.trim());
  };
  return (
    <form id={formId} className="stack continue-form" onSubmit={submit} data-testid="continue-form">
      <LeftBehind plan={plan} />
      <PlanLines plan={plan} onChooseProject={() => setChanging(true)} />
      <WhereSentence plan={plan} choice={choice} projectName={projectName} changing={changing} onChange={() => setChanging((open) => !open)} />
      {changing && <ChangeFields plan={plan} choice={choice} onChoice={setChoice} />}
      <div className="field">
        <label className="field-label" htmlFor={messageId}>
          {t('copies.continue.message')}
        </label>
        <textarea id={messageId} rows={3} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder={t('copies.continue.messagePlaceholder')} required data-autofocus data-testid="continue-message" />
        <span className="field-hint">{t('copies.continue.note')}</span>
      </div>
      <p className="small muted continue-facts" data-testid="continue-facts">
        <Trans
          t={t}
          i18nKey={tokens !== null ? 'copies.continue.facts' : 'copies.continue.factsNoTokens'}
          values={{ mode: modeLabel(plan.permissionMode), tokens: tokens !== null ? formatNumber(tokens) : '' }}
          components={{ strong, model: <span className="continue-model">{model}</span> }}
        />
      </p>
      {error}
    </form>
  );
}

/**
 * The dialog, or the sheet on a phone. Opened from the copy's page; on success the new chat here
 * opens, and the lists across devices are read again so the copy's row says it was continued.
 */
export function ContinueHere({ device, chatId, deviceName, title, onClose }: { device: string; chatId: string; deviceName: string; title: string; onClose: () => void }) {
  const { t } = useTranslation('devices');
  const phone = useMediaQuery(NARROW);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const words = useCopyErrorWords();
  const plan = useContinuePlan(device, chatId, true);
  const formId = useId();
  const [missingFolder, setMissingFolder] = useState(false);
  const start = useMutation({
    mutationFn: ({ choice, prompt }: { choice: Choice; prompt: string }) =>
      copiesApi.continue(device, chatId, {
        prompt,
        place: choice.place,
        projectId: choice.place === 'folder' ? null : choice.projectId,
        ...(choice.place === 'folder' ? { folder: choice.folder.trim() } : {}),
      }),
    onSuccess: (chat) => {
      void queryClient.invalidateQueries({ queryKey: devicesKeys.chats });
      void queryClient.invalidateQueries({ queryKey: copiesKeys.plan(device, chatId) });
      onClose();
      navigate(`/chats/${encodeURIComponent(chat.id)}`);
    },
  });
  const here = plan.data?.here ?? '';
  const dialogTitle = here ? t('copies.continue.title', { name: here }) : t('copies.page.continue');
  const blocked = plan.data?.blocked ?? null;
  const failed = plan.error ? words(t('copies.continue.planFailed', { name: deviceName }), plan.error) : null;
  const startError = start.error ? words(t('copies.continue.startFailed'), start.error) : missingFolder ? t('copies.continue.needsFolder') : null;

  let body: ReactNode;
  if (plan.isPending) {
    body = (
      <div className="stack" role="status">
        <p className="small muted">{t('copies.continue.loading', { name: deviceName })}</p>
        <Skeleton rows={4} height={18} />
      </div>
    );
  } else if (failed) {
    body = <ContinueError text={failed} />;
  } else if (plan.data && blocked) {
    body = <BlockedPlan plan={plan.data} />;
  } else if (plan.data) {
    body = (
      <PlanForm
        plan={plan.data}
        formId={formId}
        error={startError ? <ContinueError text={startError} /> : null}
        onSubmit={(choice, prompt) => {
          if (!prompt) return;
          if (choice.place === 'folder' && !choice.folder.trim()) {
            setMissingFolder(true);
            return;
          }
          setMissingFolder(false);
          start.mutate({ choice, prompt });
        }}
      />
    );
  }
  // A plan that cannot start offers no start: a button the server always refuses is not drawn
  const canStart = Boolean(plan.data) && !blocked && !failed;
  const footer = (
    <>
      {/* With nothing to start there is nothing to cancel: the one button closes */}
      <button type="button" className="btn" onClick={onClose}>
        {canStart || plan.isPending ? t('copies.continue.cancel') : t('copies.continue.close')}
      </button>
      {canStart && (
        <button
          type="submit"
          form={formId}
          className="btn btn-primary continue-start"
          disabled={start.isPending}
          data-testid="continue-start"
          data-states="idle|loading"
          data-state={start.isPending ? 'loading' : 'idle'}
          aria-busy={start.isPending || undefined}
        >
          {/* Both words share one cell, so the button keeps its width while it starts */}
          <span className="btn-states" aria-live="off">
            <span className="btn-state-idle">{t('copies.continue.start')}</span>
            <span className="btn-state-loading">{t('copies.continue.starting')}</span>
          </span>
        </button>
      )}
    </>
  );
  const subtitle = <p className="small muted continue-subtitle">{t('copies.continue.subtitle', { device: deviceName, title })}</p>;
  if (phone) {
    return (
      <Sheet open onOpenChange={(open) => !open && onClose()} title={dialogTitle} description={t('copies.continue.subtitle', { device: deviceName, title })} side="bottom" footer={<div className="continue-sheet-footer">{footer}</div>} className="continue-sheet">
        <div data-testid="continue-dialog">{body}</div>
      </Sheet>
    );
  }
  return (
    <Dialog title={dialogTitle} onClose={onClose} width={520} footer={footer}>
      <div className="stack" data-testid="continue-dialog">
        {subtitle}
        {body}
      </div>
    </Dialog>
  );
}

/** A plan that cannot start now: what was left, and why, in words; the dialog offers no start */
export function BlockedPlan({ plan }: { plan: DeviceContinuePlan }) {
  const { t } = useTranslation('devices');
  const code = copyCode(plan.blocked);
  return (
    <div className="stack">
      <LeftBehind plan={plan} />
      <ContinueError text={code ? t('copies.reason', { what: t('copies.continue.blocked'), reason: t(`copies.codes.${copyCodeKey(code)}`) }) : t('copies.continue.blocked')} />
    </div>
  );
}

function ContinueError({ text }: { text: string }) {
  return (
    <div className="alert alert-bad" role="alert" data-testid="continue-error">
      <TriangleAlert {...ICON_SM} className="alert-icon" aria-hidden />
      <div className="alert-body">{text}</div>
    </div>
  );
}
