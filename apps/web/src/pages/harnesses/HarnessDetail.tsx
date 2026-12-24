import type { HarnessDetail, HarnessLibrary, HarnessPermissions, HarnessVersion } from '@claudio/shared';
import {
  Boxes,
  ChevronDown,
  CircleAlert,
  Clock,
  ExternalLink,
  Globe,
  Layers,
  ListChecks,
  Package,
  Plus,
  ShieldAlert,
  SquareTerminal,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { TFunction } from 'i18next';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { RichText } from '@claudio/chat-ui/components/Transcript';
import { Menu, type MenuEntry } from '@claudio/ui/components/controls';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { CopyButton, ErrorBox, Segmented, Skeleton, Tag } from '@claudio/ui/components/ui';
import { formatCost, formatDate, formatNumber, formatPercent } from '@claudio/ui/lib/format';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { useProjects } from '../../api';
import { BackButton } from '../../components/shell/BackButton';
import { PhoneHeader, useOwnPhoneHeader } from '../../components/shell/PhoneHeader';
import { useHarnessDetail, useHarnessLibraries } from '../../lib/api/harness-library';
import { reviewPath, ROOT_TARGET } from '../home/harness/model';
import { newProjectWithHarness } from '../projects/starter';
import { TrustMark } from './Library';
import {
  barShares,
  commandLine,
  declaredPermissions,
  dependencyList,
  HARNESSES_PATH,
  isPublic,
  libraryLabel,
  projectHarnessHref,
  readReport,
  verdictOf,
  versionWords,
  type PermissionKind,
  type ReportMetric,
  type ReportView,
} from './model';
import { WaitingNotice } from './WaitingNotice';

const PERMISSION_ICON: Record<PermissionKind, LucideIcon> = {
  hooks: Zap,
  scripts: SquareTerminal,
  create: Package,
  ci: Workflow,
  dependencies: Boxes,
  packageScripts: ListChecks,
  settings: Layers,
  allow: ShieldAlert,
  network: Globe,
};

const Mono = ({ children }: { children: ReactNode }) => <span className="mono">{children}</span>;

/** One kind of thing the harness declares it runs or touches: how many, then each, exactly as written */
function PermissionRow({ kind, permissions }: { kind: PermissionKind; permissions: HarnessPermissions }) {
  const { t } = useTranslation('harnessLibrary');
  const Icon = PERMISSION_ICON[kind];
  let count = 0;
  let body: ReactNode = null;
  switch (kind) {
    case 'hooks':
      count = permissions.hooks.length;
      body = permissions.hooks.map((hook) => (
        <span key={`${hook.event}-${hook.script}`} className="harness-perm-item">
          {t(`permissions.event.${hook.event}`)} → <Mono>{hook.script}</Mono>. {hook.why}
        </span>
      ));
      break;
    case 'scripts':
      count = permissions.scripts.length;
      body = permissions.scripts.map((script) => (
        <span key={script.id} className="harness-perm-item">
          <Mono>{commandLine(script.command)}</Mono>, {t(`permissions.when.${script.when}`)}
          {script.why ? `. ${script.why}` : ''}
        </span>
      ));
      break;
    case 'create':
      count = 1;
      body = permissions.create && (
        <span className="harness-perm-item">
          <Mono>{commandLine(permissions.create.command)}</Mono>
          {permissions.create.network ? `, ${t('permissions.createNetwork')}` : ''}
          {permissions.create.why ? `. ${permissions.create.why}` : ''}
        </span>
      );
      break;
    case 'ci':
      count = permissions.ci.length;
      body = permissions.ci.map((workflow) => {
        const grants = Object.entries(workflow.permissions);
        return (
          <span key={workflow.file} className="harness-perm-item">
            <Mono>{workflow.file}</Mono>
            {grants.length > 0 && (
              <>
                {', '}
                {t('permissions.ciGrants')} <Mono>{grants.map(([scope, level]) => `${scope}: ${level}`).join(', ')}</Mono>
              </>
            )}
            {', '}
            {workflow.secrets.length === 0 ? t('permissions.ciNoSecrets') : t('permissions.ciSecrets', { list: workflow.secrets.join(', ') })}
            {workflow.actions.length > 0 && `, ${t('permissions.ciActions', { count: workflow.actions.length, n: formatNumber(workflow.actions.length) })}`}
          </span>
        );
      });
      break;
    case 'dependencies': {
      const list = dependencyList(permissions);
      count = list.length;
      body = (
        <span className="harness-perm-item">
          {list.map((entry, at) => (
            <span key={`${entry.ecosystem}-${entry.spec}`}>
              {at > 0 && ', '}
              <Mono>{entry.spec}</Mono>
            </span>
          ))}
        </span>
      );
      break;
    }
    case 'packageScripts':
      count = permissions.packageScripts.length;
      body = (
        <span className="harness-perm-item">
          {permissions.packageScripts.map((name, at) => (
            <span key={name}>
              {at > 0 && ', '}
              <Mono>{name}</Mono>
            </span>
          ))}
        </span>
      );
      break;
    case 'settings':
      count = permissions.settings.length;
      body = (
        <span className="harness-perm-item">
          {permissions.settings.map((pointer, at) => (
            <span key={pointer}>
              {at > 0 && ', '}
              <Mono>{pointer}</Mono>
            </span>
          ))}
        </span>
      );
      break;
    case 'allow':
      count = permissions.allow.length;
      body = (
        <span className="harness-perm-item">
          {permissions.allow.map((entry, at) => (
            <span key={entry}>
              {at > 0 && ', '}
              <Mono>{entry}</Mono>
            </span>
          ))}
        </span>
      );
      break;
    case 'network':
      count = permissions.network.length;
      body = (
        <span className="harness-perm-item">
          {t('permissions.networkOnly')}{' '}
          {permissions.network.map((host, at) => (
            <span key={host}>
              {at > 0 && ', '}
              <Mono>{host}</Mono>
            </span>
          ))}
        </span>
      );
      break;
  }
  return (
    <li className="harness-risk-row">
      <Icon {...ICON_SM} />
      <span>
        <b>{t(`permissions.kind.${kind}`, { count, n: formatNumber(count) })}</b>
        {body && <span className="harness-perm-items">{body}</span>}
      </span>
    </li>
  );
}

/** "What it runs and what it touches": the harness's `permissions.json`, row by row, before anything is applied */
function PermissionsSection({ permissions }: { permissions: HarnessPermissions }) {
  const { t } = useTranslation('harnessLibrary');
  const kinds = declaredPermissions(permissions);
  return (
    <section className="harness-section" aria-labelledby="harness-permissions">
      <div className="harness-section-head">
        <h2 id="harness-permissions">{t('permissions.title')}</h2>
        <span className="small muted">{t('permissions.source')}</span>
      </div>
      <ul className="harness-risk">
        {kinds.length === 0 && (
          <li className="harness-risk-row">
            <Layers {...ICON_SM} />
            <span>
              <b>{t('permissions.none')}</b>
            </span>
          </li>
        )}
        {kinds.map((kind) => (
          <PermissionRow key={kind} kind={kind} permissions={permissions} />
        ))}
        <li className="harness-risk-row">
          <ShieldAlert {...ICON_SM} />
          <span>
            <b>{t('permissions.nothingByDefault')}</b> {t('permissions.nothingByDefaultText')}
          </span>
        </li>
      </ul>
    </section>
  );
}

function metricValue(metric: ReportMetric, value: number, t: TFunction<'harnessLibrary'>, plain = false): string {
  switch (metric.id) {
    case 'resolved':
      // The noise of a count is a count: "3", where a value is "18 of 24"
      return plain || metric.of === null ? formatNumber(value) : t('report.outOf', { n: formatNumber(value), of: formatNumber(metric.of) });
    case 'checks':
      return formatPercent(value * 100);
    case 'cost':
      return formatCost(value);
    case 'steps':
      return formatNumber(value, { maximumFractionDigits: 1 });
  }
}

/** The sentence under a measure: how far apart the arms are, and whether that is more than the noise */
function Verdict({ metric }: { metric: ReportMetric }) {
  const { t } = useTranslation('harnessLibrary');
  const { verdict, diff } = verdictOf(metric);
  const size = Math.abs(diff);
  const direction = diff > 0 ? 'more' : 'less';
  if (verdict === 'none') {
    return (
      <span className="harness-verdict">
        <b>{t('report.noDifference')}</b> {t('report.noDifferenceText', { a: metricValue(metric, metric.with, t), b: metricValue(metric, metric.without, t) })}
      </span>
    );
  }
  if (size === 0) {
    return (
      <span className="harness-verdict">
        <b>{t('report.same')}</b>
      </span>
    );
  }
  const lead =
    metric.id === 'checks'
      ? t(`report.lead.checks.${direction}`, { count: Math.round(size * 100), n: formatNumber(Math.round(size * 100)) })
      : metric.id === 'cost'
        ? t(`report.lead.cost.${direction}`, { n: formatCost(size) })
        : metric.id === 'steps'
          ? t(`report.lead.steps.${direction}`, { count: Math.round(size), n: formatNumber(size, { maximumFractionDigits: 1 }) })
          : t(`report.lead.resolved.${direction}`, { n: formatNumber(size) });
  return (
    <span className="harness-verdict">
      <b>{lead}</b> {verdict === 'unknown' ? t('report.noEstimate') : t('report.aboveNoise', { noise: metricValue(metric, metric.noise ?? 0, t, true) })}
    </span>
  );
}

function MetricRow({ metric }: { metric: ReportMetric }) {
  const { t } = useTranslation('harnessLibrary');
  const share = barShares(metric);
  return (
    <div className="harness-metric">
      <span className="harness-metric-label">
        {t(`report.metric.${metric.id}.label`)}
        <span className="muted">{t(`report.metric.${metric.id}.hint`, { of: metric.of ?? 0, n: formatNumber(metric.of ?? 0) })}</span>
      </span>
      <div className="harness-bars">
        <span className="harness-bar is-with">
          <span>{t('report.with')}</span>
          <span className="bar" aria-hidden>
            <i style={{ width: `${share.with}%` }} />
          </span>
          <span className="v">{metricValue(metric, metric.with, t)}</span>
        </span>
        <span className="harness-bar is-without">
          <span>{t('report.without')}</span>
          <span className="bar" aria-hidden>
            <i style={{ width: `${share.without}%` }} />
          </span>
          <span className="v">{metricValue(metric, metric.without, t)}</span>
        </span>
      </div>
      <Verdict metric={metric} />
    </div>
  );
}

/**
 * Measured quality: two bars per measure, with the harness and without it on the same tasks, and the
 * difference in words. A difference under the noise is "no measurable difference", never a win.
 */
function ReportSection({ report }: { report: ReportView | null }) {
  const { t } = useTranslation('harnessLibrary');
  const facts = report
    ? [
        report.tasks !== null && t('report.tasks', { count: report.tasks, n: formatNumber(report.tasks) }),
        report.samples !== null && t('report.samples', { count: report.samples, n: formatNumber(report.samples) }),
        report.model,
        report.measuredAt && `${formatDate(report.measuredAt)}${report.version ? `, ${t('report.version', { version: report.version })}` : ''}`,
      ].filter((fact): fact is string => typeof fact === 'string' && fact !== '')
    : [];
  return (
    <section className="harness-section" aria-labelledby="harness-report">
      <div className="harness-section-head">
        <h2 id="harness-report">{t('report.title')}</h2>
        {facts.length > 0 && <span className="small muted">{facts.join(' · ')}</span>}
      </div>
      {report ? <div className="harness-metrics">{report.metrics.map((metric) => <MetricRow key={metric.id} metric={metric} />)}</div> : <p className="small muted">{t('report.unreadable')}</p>}
    </section>
  );
}

/** What it brings that the library declares in its manifest: the checks it sets up, its parameters and its starter */
function BringsSection({ detail }: { detail: HarnessDetail }) {
  const { t } = useTranslation('harnessLibrary');
  const empty = detail.checks.length === 0 && detail.params.length === 0 && !detail.starter;
  return (
    <section className="harness-section" aria-labelledby="harness-brings">
      <h2 id="harness-brings">{t('brings.title')}</h2>
      {empty && <p className="small muted">{t('brings.empty')}</p>}
      <div className="harness-brings">
        {detail.checks.length > 0 && (
          <div className="harness-bring">
            <span className="harness-bring-head">
              <ListChecks {...ICON_SM} />
              {t('brings.checks')}
            </span>
            {detail.checks.map((check) => (
              <span key={`${check.part}-${check.name}`} className="harness-lit">
                <Mono>{check.command}</Mono>
                <span className="muted">{check.name}</span>
              </span>
            ))}
            <p>{t('brings.checksText')}</p>
          </div>
        )}
        {detail.starter && (
          <div className="harness-bring">
            <span className="harness-bring-head">
              <Package {...ICON_SM} />
              {t('brings.starter')}
            </span>
            <span className="harness-lit">
              <Mono>{commandLine(detail.starter.command)}</Mono>
            </span>
            <p>{t('brings.starterText')}</p>
          </div>
        )}
        {detail.params.length > 0 && (
          <div className="harness-bring">
            <span className="harness-bring-head">
              <Layers {...ICON_SM} />
              {t('brings.params')}
            </span>
            {detail.params.map((param) => (
              <span key={param.name} className="harness-lit">
                <Mono>{param.name}</Mono>
                <span className="muted">
                  {param.type === 'enum' ? param.values.join(' | ') : t(`brings.type.${param.type}`)}
                  {param.default !== null && ` · ${t('brings.default', { value: String(param.default) })}`}
                </span>
              </span>
            ))}
            <p>{t('brings.paramsText')}</p>
          </div>
        )}
      </div>
    </section>
  );
}

/** The command that applies it without Claudio, with the one button that copies it */
function CommandBox({ command }: { command: string }) {
  const { t } = useTranslation('harnessLibrary');
  return (
    <span className="harness-cmd">
      <span className="harness-cmd-text" title={command}>
        <span className="harness-cmd-prompt" aria-hidden>
          ${' '}
        </span>
        {command}
      </span>
      <CopyButton text={command} label={t('detail.copyCommand')} shown />
    </span>
  );
}

const VERSION_STATE_ICON = { waiting: Clock, revoked: CircleAlert } as const;

function VersionRow({ version, current, href }: { version: HarnessVersion; current: boolean; href: string }) {
  const { t } = useTranslation('harnessLibrary');
  const words = versionWords(version);
  const Icon = words.kind === 'waiting' ? VERSION_STATE_ICON.waiting : words.kind === 'revoked' ? VERSION_STATE_ICON.revoked : null;
  return (
    <li className="harness-ver-row">
      <Link to={href} className="harness-ver-link" {...(current ? { 'aria-current': 'true' as const } : {})}>
        <span className="harness-ver-n">{version.version}</span>
        <span className={`harness-ver-words ${words.kind === 'revoked' ? 'is-bad' : ''}`.trim()}>
          {Icon && <Icon {...ICON_SM} />}
          {words.kind === 'offered' && t('versions.offered', { published: formatDate(words.publishedAt), offered: formatDate(words.offeredAt) })}
          {words.kind === 'offered-at-once' && formatDate(words.publishedAt)}
          {words.kind === 'waiting' && t('versions.waiting', { published: formatDate(words.publishedAt), count: words.days, n: formatNumber(words.days) })}
          {words.kind === 'revoked' && t('versions.revoked', { reason: words.reason })}
        </span>
      </Link>
    </li>
  );
}

function MetaRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="harness-mrow">
      <span>{label}</span>
      <span>{children}</span>
    </div>
  );
}

const isWebAddress = (url: string) => /^https:\/\//i.test(url);

function Aside({ detail, library, base }: { detail: HarnessDetail; library: HarnessLibrary | undefined; base: string }) {
  const { t } = useTranslation('harnessLibrary');
  const current = detail.versions.find((version) => version.version === detail.version);
  const publicLibrary = library?.public === true;
  return (
    <aside className="harness-aside">
      <div className="harness-meta-rows">
        {detail.maintainers.length > 0 && (
          <MetaRow label={t('meta.maintainers')}>
            <span className="mono">{detail.maintainers.join(', ')}</span>
          </MetaRow>
        )}
        <MetaRow label={t('meta.repository')}>
          {isWebAddress(detail.libraryUrl) ? (
            <a className="harness-repo" href={detail.libraryUrl} target="_blank" rel="noopener noreferrer">
              <span className="mono break">{libraryLabel(detail.libraryUrl)}</span>
              <ExternalLink {...ICON_SM} />
              <span className="sr-only">{t('meta.opensOutside')}</span>
            </a>
          ) : (
            <span className="mono break">{libraryLabel(detail.libraryUrl)}</span>
          )}
        </MetaRow>
        {detail.stacks.length > 0 && <MetaRow label={t('meta.stack')}>{detail.stacks.join(' · ')}</MetaRow>}
        <MetaRow label={t('meta.version')}>
          <span className="tnum">
            {detail.version}
            {current && (
              <>
                {' · '}
                {t('meta.commit')} <span className="mono">{current.commit.slice(0, 7)}</span>
              </>
            )}
          </span>
        </MetaRow>
        <MetaRow label={t('meta.scope')}>{t(`meta.scopes.${detail.scope}`)}</MetaRow>
      </div>

      <section className="harness-aside-section" aria-labelledby="harness-trust">
        <span id="harness-trust" className="section-label">
          {t('trust.title')}
        </span>
        <TrustMark isPublicLibrary={publicLibrary} />
        <span className="small muted">{publicLibrary ? t('trust.publicText') : t('trust.privateText')}</span>
      </section>

      <section className="harness-aside-section" aria-labelledby="harness-versions">
        <span id="harness-versions" className="section-label">
          {t('versions.title')}
        </span>
        <ul className="harness-vers">
          {detail.versions.map((version) => (
            <VersionRow key={version.version} version={version} current={version.version === detail.version} href={`${base}?version=${encodeURIComponent(version.version)}`} />
          ))}
        </ul>
        <span className="small muted">{t('versions.wait', { count: library?.waitDays ?? 7, n: formatNumber(library?.waitDays ?? 7) })}</span>
      </section>
    </aside>
  );
}

/**
 * "Apply to a project": the repositories Claudio knows, each leading to its Harness tab where the
 * apply is reviewed. A version that waits is never applied by default, so then the choice says
 * "use this version now" and opens the review with that version named.
 */
function ApplyMenu({ waiting }: { waiting: { harness: string; version: string } | null }) {
  const { t } = useTranslation('harnessLibrary');
  const navigate = useNavigate();
  const projects = useProjects();
  const repositories = (projects.data ?? []).filter((project) => project.exists && project.repo !== null);
  const entries: MenuEntry[] =
    repositories.length === 0
      ? [{ id: 'none', label: t('detail.noRepositories'), disabled: true, disabledReason: t('detail.noRepositoriesWhy') }]
      : repositories.map((project) => ({
          id: project.id,
          label: project.name,
          text: project.name,
          onSelect: () => navigate(waiting ? reviewPath(project.id, { op: 'apply', harness: waiting.harness, version: waiting.version, target: ROOT_TARGET }) : projectHarnessHref(project.id)),
        }));
  const label = t(waiting ? 'detail.useNow' : 'detail.apply');
  return (
    <Menu
      label={label}
      entries={entries}
      align="start"
      trigger={
        // Taking a version before its wait is over is the person's choice, not the screen's primary action
        <button type="button" className={waiting ? 'btn' : 'btn btn-primary'}>
          <Layers {...ICON} />
          {label}
          <ChevronDown {...ICON_SM} />
        </button>
      }
    />
  );
}

/** A harness with a starter can also make the project: the wizard opens on it, and its command is accepted there */
function CreateProjectLink({ detail }: { detail: HarnessDetail }) {
  const { t } = useTranslation('harnessLibrary');
  if (!detail.starter) return null;
  return (
    <Link to={newProjectWithHarness(detail.id, detail.version)} className="btn">
      <Plus {...ICON} />
      {t('detail.createProject')}
    </Link>
  );
}

function ReadmeSection({ readme }: { readme: string }) {
  return (
    <section className="harness-section harness-readme" aria-label="README">
      <RichText text={readme} />
    </section>
  );
}

type View = 'brings' | 'readme';

/**
 * One harness of a library (DesktopHarnessDetail, MobileHarnessDetail): what it runs and touches
 * before anything else, what it brings, how it measured against no harness, and the versions with
 * their wait. Applying it is the Harness tab's; here it only leads there.
 */
export function HarnessDetailPage() {
  const { t } = useTranslation('harnessLibrary');
  const { namespace = '', name = '' } = useParams();
  const [params] = useSearchParams();
  const version = params.get('version') ?? undefined;
  const narrow = useMediaQuery(NARROW);
  const ownHead = useOwnPhoneHeader();
  const [view, setView] = useState<View>('brings');
  const detail = useHarnessDetail(namespace, name, version);
  const libraries = useHarnessLibraries();

  // While the harness is not there yet (or never will be) the screen still has its heading and its way back
  const stateHead = ownHead ? (
    <PhoneHeader title={<span className="mono">{name}</span>} back={{ label: t('detail.back'), fallback: HARNESSES_PATH }} />
  ) : (
    <div className="harness-head">
      <BackButton fallback={HARNESSES_PATH} label={t('detail.back')} />
      <div className="harness-head-main">
        <div className="harness-title-line">
          <h1 className="mono">{name}</h1>
        </div>
      </div>
    </div>
  );
  if (detail.isError) {
    return (
      <div className="harness-page">
        {stateHead}
        <ErrorBox error={detail.error} title={t('detail.loadFailed')} />
      </div>
    );
  }
  if (!detail.data) {
    return (
      <div className="harness-page">
        {stateHead}
        <Skeleton rows={6} height={48} />
      </div>
    );
  }

  const data = detail.data;
  const library = libraries.data?.libraries.find((entry) => entry.namespace === data.namespace);
  const base = `${HARNESSES_PATH}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`;
  const report = readReport(data.evalReport);
  const hasReport = data.evalReport !== null;
  const current = data.versions.find((entry) => entry.version === data.version);
  const revoked = current?.state === 'revoked' ? current : null;
  const waiting = current?.state === 'waiting' ? current : null;
  const sooner = waiting ? { harness: data.id, version: waiting.version } : null;

  const head = (
    <div className="harness-head">
      {!ownHead && <BackButton fallback={HARNESSES_PATH} label={t('detail.back')} />}
      <div className="harness-head-main">
        <div className="harness-title-line">
          {/* On a phone the header above is the screen's h1 */}
          {!ownHead && <h1 className="mono">{data.name}</h1>}
          <TrustMark isPublicLibrary={isPublic(data.namespace, library ? [library] : [])} />
          {hasReport && <Tag>{t('card.measured')}</Tag>}
        </div>
        <p className="harness-summary">{data.description || data.summary}</p>
        {!narrow && (
          <div className="harness-actions">
            <ApplyMenu waiting={sooner} />
            <CreateProjectLink detail={data} />
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="harness-page harness-detail">
      {ownHead && <PhoneHeader title={<span className="mono">{data.name}</span>} back={{ label: t('detail.back'), fallback: HARNESSES_PATH }} />}
      <div className="harness-grid-detail">
        <div className="harness-main">
          {head}
          {waiting && <WaitingNotice version={waiting} />}
          {revoked && (
            <div className="alert alert-bad" role="alert">
              <CircleAlert {...ICON_SM} className="alert-icon" />
              <span className="alert-body">
                <strong>{t('detail.revoked')}</strong> {revoked.revocation?.reason}
              </span>
            </div>
          )}
          <PermissionsSection permissions={data.permissions} />
          <div className="harness-switch">
            <Segmented
              label={t('detail.view')}
              value={view}
              onChange={setView}
              options={[
                { value: 'brings', label: t('detail.views.brings') },
                { value: 'readme', label: t('detail.views.readme'), disabled: !data.readme, ...(data.readme ? {} : { title: t('detail.noReadme') }) },
              ]}
            />
            <span className="grow" />
            <CommandBox command={data.command} />
          </div>
          {view === 'readme' && data.readme ? (
            <ReadmeSection readme={data.readme} />
          ) : (
            <>
              {hasReport && <ReportSection report={report} />}
              <BringsSection detail={data} />
            </>
          )}
        </div>
        <Aside detail={data} library={library} base={base} />
      </div>
      {narrow && (
        <div className="harness-apply-bar">
          <ApplyMenu waiting={sooner} />
          <CreateProjectLink detail={data} />
        </div>
      )}
    </div>
  );
}
