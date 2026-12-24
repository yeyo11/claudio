import type { HarnessApplication, HarnessLibrary, HarnessRecommendation, HarnessSummary, Project, ProjectHarnesses } from '@claudio/shared';
import { Clock, Code, GitCommitHorizontal, Layers, Package, Plus, Sparkles, Trash2, ChevronRight, Zap } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { MoreActions, type MenuEntry } from '@claudio/ui/components/controls';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { MiddleCut } from '@claudio/ui/components/MiddleCut';
import { Empty, ErrorBox, Skeleton } from '@claudio/ui/components/ui';
import { formatDate, formatNumber } from '@claudio/ui/lib/format';
import { useHarnessCatalog, useHarnessLibraries, useProjectHarnesses } from '../../../lib/api/harnesses';
import { useAppliedChecks } from '../../../lib/api/harness-starter';
import { waitingVersion } from '../../harnesses/model';
import { verifyChecksHref } from './checks';
import {
  changedClaims,
  changedPaths,
  claimPaths,
  declinedRecords,
  foldedState,
  harnessName,
  itemSubject,
  libraryHarnessPath,
  libraryName,
  libraryPath,
  reviewPath,
  shortDay,
  summarize,
  targetNodes,
  versionOf,
  workspaceFile,
  type TargetNode,
} from './model';
import { StateBadge } from './parts';

/** What the rows ask of the page beyond the lock: which libraries are public and what the catalogue holds */
interface Facts {
  libraries: readonly HarnessLibrary[];
  harnesses: readonly HarnessSummary[];
}

const libraryOf = (facts: Facts, url: string): HarnessLibrary | undefined => facts.libraries.find((l) => l.url === url);

/**
 * The Harness tab (docs/plans/harnesses.md §10.3): the repository as a tree, its root and each
 * package, with the harnesses applied to each, how each stands and what could be applied where. It
 * only reads; every action leads to the review, where nothing is written before the person has
 * read it.
 */
export function ProjectHarness({ project }: { project: Project }) {
  const { t } = useTranslation('harness');
  const git = project.repo !== null;
  const data = useProjectHarnesses(project.id, git);
  const libraries = useHarnessLibraries();
  const catalog = useHarnessCatalog(git);

  if (!git)
    return (
      <Empty title={t('page.notGit')} icon={Layers}>
        {t('page.notGitHint')}
      </Empty>
    );
  if (data.error)
    return (
      <div className="h-page">
        <ErrorBox error={data.error} title={t('page.loadFailed')} />
        <button type="button" className="btn" onClick={() => void data.refetch()}>
          {t('page.retry')}
        </button>
      </div>
    );
  if (!data.data) return <Skeleton rows={6} height={18} />;

  const facts: Facts = { libraries: libraries.data?.libraries ?? [], harnesses: catalog.data?.harnesses ?? [] };
  return <HarnessTab project={project} data={data.data} facts={facts} />;
}

function HarnessTab({ project, data, facts }: { project: Project; data: ProjectHarnesses; facts: Facts }) {
  const { t } = useTranslation('harness');
  const nodes = targetNodes(data);
  const summary = summarize(data);
  const file = workspaceFile(nodes.flatMap((n) => n.workspaces));
  const targets = t('summary.targets', { count: nodes.length, n: formatNumber(nodes.length) });
  // Below the phone breakpoint the page's own header carries the count and the way to the library
  const narrow = useMediaQuery(NARROW);
  const applied = summary.harnesses > 0 ? t('summary.in', { harnesses: t('summary.harnesses', { count: summary.harnesses, n: formatNumber(summary.harnesses) }), targets }) : t('summary.none', { targets });
  const nothingHere = data.applications.length === 0 && nodes.every((n) => n.recommendations.length === 0);

  return (
    <div className="h-page">
      {data.errors.length > 0 && (
        <div className="alert alert-warn" role="alert">
          <div className="alert-body">
            <strong>{t('page.readErrors')}</strong>
            <ul className="h-errors">
              {data.errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {!narrow && (
      <div className="h-summary">
        <p className="small muted tnum h-summary-line">
          {applied}
          {summary.updates > 0 && (
            <>
              {' · '}
              <span className="h-tone-idle">{t('summary.updates', { count: summary.updates, n: formatNumber(summary.updates) })}</span>
            </>
          )}
          {summary.drift > 0 && (
            <>
              {' · '}
              <span className="h-tone-warn">{t('summary.drift', { count: summary.drift, n: formatNumber(summary.drift) })}</span>
            </>
          )}
          {summary.revoked > 0 && (
            <>
              {' · '}
              <span className="h-tone-bad">{t('summary.revoked', { count: summary.revoked, n: formatNumber(summary.revoked) })}</span>
            </>
          )}
        </p>
        <Link to="/harnesses" className="btn">
          <Layers {...ICON} />
          {t('page.browse')}
        </Link>
      </div>
      )}
      <div className="h-layout">
        <section className="card h-repo" aria-label={t('repo.title')}>
          <div className="card-head">
            <h2 className="h-repo-title">{t('repo.title')}</h2>
            <span className="small muted h-repo-hint">
              {file ? <Trans t={t} i18nKey="repo.hint" values={{ file }} components={{ file: <span className="mono" /> }} /> : t('repo.hintSingle')}
            </span>
          </div>
          {nothingHere ? (
            <Empty title={t('page.emptyTitle')} icon={Layers} action={<Link to="/harnesses" className="btn">{t('page.browse')}</Link>}>
              {t('page.emptyHint')}
            </Empty>
          ) : (
            <div className="h-tree">
              {nodes.map((node) => (
                <Target key={node.target} project={project} node={node} facts={facts} />
              ))}
            </div>
          )}
        </section>
        <Aside project={project} data={data} facts={facts} />
      </div>
    </div>
  );
}

/** A target starts open when something there needs a look: a harness not up to date, or one that fits */
const startsOpen = (node: TargetNode): boolean => node.root || node.recommendations.length > 0 || node.applications.some((a) => a.state !== 'up-to-date');

function Target({ project, node, facts }: { project: Project; node: TargetNode; facts: Facts }) {
  const { t } = useTranslation('harness');
  const [open, setOpen] = useState(startsOpen(node));
  const folded = foldedState(node);
  const Icon = node.root ? GitCommitHorizontal : Package;
  return (
    <div className={`h-node${open ? ' open' : ''}`}>
      <div className="h-target">
        <button type="button" className="h-twist" aria-expanded={open} aria-label={t('target.expand', { path: node.root ? t('target.root') : node.target })} onClick={() => setOpen((o) => !o)}>
          <ChevronRight {...ICON_SM} />
        </button>
        <span className="h-tname">
          <Icon {...ICON_SM} />
          <span className="h-tpath">{node.root ? project.name : node.target}</span>
          {node.name && <span className="mono h-tmeta">{node.name}</span>}
          {node.root && <span className="h-tmeta">{t('target.root')}</span>}
          {node.facts.length > 0 && <span className="h-tmeta">{node.facts.join(' · ')}</span>}
          {!open && node.applications[0] && (
            <span className="h-sum">
              <span className="mono h-sum-name">{harnessName(node.applications[0].harness)}</span>
              {node.applications.length > 1 && <span className="h-tmeta tnum">+{formatNumber(node.applications.length - 1)}</span>}
              {folded && <StateBadge state={folded} />}
            </span>
          )}
        </span>
        <span className="h-acts">
          <Link to={libraryPath(project.id, node.target)} className="btn btn-quiet btn-small">
            <Plus {...ICON_SM} />
            {node.root ? t('target.applyRoot') : t('target.applyHere')}
            {/* Said after the visible words, so a voice command that reads them still finds the link */}
            <span className="sr-only"> {t('target.applyIn', { path: node.root ? t('target.root') : node.target })}</span>
          </Link>
        </span>
      </div>
      {/* Folded only on a wide box: a phone lists every target open, as MobileHarness draws it */}
      <div className="h-kids">
        {node.applications.map((app) => (
          <AppRow key={`${app.harness}@${app.target}`} project={project} app={app} facts={facts} />
        ))}
        {node.recommendations.map((rec) => (
          <Recommendation key={rec.harness} project={project} node={node} rec={rec} facts={facts} />
        ))}
        {node.applications.length === 0 && node.recommendations.length === 0 && <p className="h-empty-line">{t('target.none')}</p>}
      </div>
    </div>
  );
}

function AppRow({ project, app, facts }: { project: Project; app: HarnessApplication; facts: Facts }) {
  const { t } = useTranslation('harness');
  const navigate = useNavigate();
  const name = harnessName(app.harness);
  const library = libraryOf(facts, app.libraryUrl);
  const [open, setOpen] = useState(app.state === 'update-available' || app.state === 'revoked');
  const [filesShown, setFilesShown] = useState(false);
  const files = claimPaths(app).length;
  const edited = changedPaths(app).length;
  const review = (op: 'update' | 'remove') =>
    reviewPath(project.id, { op, harness: app.harness, target: app.target, ...(op === 'update' && app.latest ? { version: app.latest } : {}) });
  const menu: MenuEntry[] = [
    { id: 'library', label: t('app.library'), icon: Layers, onSelect: () => navigate(libraryHarnessPath(app.harness)) },
    { id: 'files', label: t('app.files'), icon: Code, onSelect: () => { setOpen(true); setFilesShown((shown) => !shown); } },
    { id: 'sep', separator: true },
    { id: 'remove', label: t('app.removeHere'), icon: Trash2, destructive: true, onSelect: () => navigate(review('remove')) },
  ];
  return (
    <div className={`h-appbox${app.state === 'update-available' ? ' sel' : ''}`}>
      <div className="h-app">
        <span className="h-ico" aria-hidden>
          <Layers {...ICON_SM} />
        </span>
        <span className="h-app-main">
          <span className="h-app-line">
            <span className="h-name">{name}</span>
            <span className="h-ver">{app.version}</span>
            <StateBadge state={app.state} version={app.latest} />
          </span>
          <span className="h-app-meta">
            {library && <span>{[library.public ? t('app.public') : t('app.private'), library.public ? t('app.reviewed') : null].filter(Boolean).join(' · ')}</span>}
            <span>{edited > 0 ? t('app.editedOf', { count: files, n: formatNumber(files), edited: formatNumber(edited) }) : t('app.files', { count: files, n: formatNumber(files) })}</span>
            {/* What the person declined was never written: a fact of the application, not a change to it */}
            {app.declined.length > 0 && (
              <span className="h-declined-count">{t('app.declined', { count: app.declined.length, n: formatNumber(app.declined.length) })}</span>
            )}
          </span>
        </span>
        <span className="h-acts">
          {/* A file the team edited makes the state "local changes", and that is when an update has most to merge: the way in must not depend on the state alone */}
          {app.updateAvailable && app.latest && (app.state === 'update-available' || app.state === 'drift') && (
            <Link to={review('update')} className="btn btn-small">
              <Zap {...ICON_SM} />
              {t('app.reviewUpdate')}
            </Link>
          )}
          {app.state === 'drift' && (
            <button type="button" className="btn btn-small" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              <Code {...ICON_SM} />
              {open ? t('app.hideChanges') : t('app.viewChanges')}
            </button>
          )}
          {app.state === 'revoked' && (
            <Link to={review('remove')} className="btn btn-small">
              {t('app.remove')}
            </Link>
          )}
          <MoreActions entries={menu} label={t('app.more', { name })} />
        </span>
      </div>
      {open && <AppDetail app={app} facts={facts} filesShown={filesShown} />}
    </div>
  );
}

/** What an application's row says when it is opened: the offer, what the team changed, why it is revoked */
function AppDetail({ app, facts, filesShown }: { app: HarnessApplication; facts: Facts; filesShown: boolean }) {
  const { t } = useTranslation('harness');
  const summary = facts.harnesses.find((h) => h.id === app.harness);
  const offered = versionOf(summary?.versions, app.latest);
  const changed = changedClaims(app);
  const executables = new Set(app.claims.filter((c) => c.executable).map((c) => c.path));
  const lines: ReactNode[] = [];
  if (app.revoked) {
    lines.push(
      <span key="revoked" className="h-detail-bad">
        {t('detail.revoked', { reason: app.revoked.reason })}
        {app.revoked.advisory ? ` · ${t('detail.advisory', { advisory: app.revoked.advisory })}` : ''}
      </span>,
      <span key="next">{t('detail.revokedNext')}</span>,
    );
  }
  if (app.updateAvailable && app.latest && app.state !== 'revoked') {
    lines.push(
      <span key="offer" className="h-detail-line">
        <span className="section-label">
          {app.version} <span className="h-arrow">→</span> {app.latest}
        </span>
        {offered && <span className="h-faint">{t('detail.published', { published: shortDay(offered.publishedAt), offered: shortDay(offered.offeredAt) })}</span>}
      </span>,
    );
    if (summary) lines.push(<span key="what">{summary.summary}</span>);
  }
  if (changed.length > 0) {
    lines.push(
      <span key="drift">{t('detail.driftNote')}</span>,
      <ul key="claims" className="h-claims">
        {changed.map((claim) => (
          <li key={claim.claim}>
            <span className="mono">{claim.path}</span>
            <span className="h-faint">{t(`detail.claim.${claim.state}`)}</span>
          </li>
        ))}
      </ul>,
    );
  }
  if (app.executableDrift.length > 0) lines.push(<span key="exec" className="h-detail-warn">{t('detail.executableDrift')}</span>);
  const declined = declinedRecords(app);
  if (declined.length > 0) {
    lines.push(
      <span key="declined-label" className="section-label">
        {t('detail.declined')}
      </span>,
      <span key="declined-note">{t('detail.declinedNote')}</span>,
      <ul key="declined" className="h-claims h-declined">
        {declined.map(({ record, with: taken }) => (
          <li key={record.id}>
            <span className="mono">{itemSubject(record)}</span>
            <span className="h-faint">{record.onlyFor === null ? t('detail.declinedByYou') : t('detail.declinedWith', { item: itemSubject({ id: record.onlyFor }) })}</span>
            {taken.map((other) => (
              <span key={other.id} className="h-declined-with">
                <span className="mono">{itemSubject(other)}</span>
                <span className="h-faint">{t('detail.declinedAlong')}</span>
              </span>
            ))}
          </li>
        ))}
      </ul>,
    );
  }
  for (const warning of app.warnings) lines.push(<span key={warning}>{warning}</span>);
  if (filesShown || (changed.length === 0 && app.state !== 'update-available')) {
    lines.push(
      <span key="wrote" className="section-label">
        {t('detail.files')}
      </span>,
      <ul key="all" className="h-claims">
        {claimPaths(app).map((path) => (
          <li key={path}>
            <span className="mono">{path}</span>
            {executables.has(path) && <span className="h-faint">{t('detail.executable')}</span>}
          </li>
        ))}
      </ul>,
    );
  }
  return <div className="h-detail">{lines}</div>;
}

function Recommendation({ project, node, rec, facts }: { project: Project; node: TargetNode; rec: HarnessRecommendation; facts: Facts }) {
  const { t } = useTranslation('harness');
  const summary = facts.harnesses.find((h) => h.id === rec.harness);
  const library = summary ? libraryOf(facts, summary.libraryUrl) : undefined;
  const waiting = summary ? waitingVersion(summary) : null;
  const version = summary?.latest ?? waiting?.version;
  const why = rec.evidence.filter((e) => e.holds && !e.negated).map((e) => e.text);
  const kept = rec.existing.map((e) => e.path);
  return (
    <div className="h-rec">
      <span className="h-ico" aria-hidden>
        <Sparkles {...ICON_SM} />
      </span>
      <span className="h-app-main">
        <span className="h-app-line">
          <span className="h-empty-line">{t('target.none')}</span>
          <span className="small muted">{t('target.fits')}</span>
          <span className="h-name">{harnessName(rec.harness)}</span>
          {version && <span className="h-ver">{version}</span>}
          {waiting && (
            <span className="h-waiting h-tone-warn">
              <Clock {...ICON_SM} />
              {t('target.waiting', { date: formatDate(waiting.offeredAt) })}
            </span>
          )}
        </span>
        <span className="h-app-meta">
          {why.length > 0 && <span>{t('target.because', { evidence: why.join(' · ') })}</span>}
          {library && <span>{[library.public ? t('app.public') : t('app.private'), library.public ? t('app.reviewed') : null].filter(Boolean).join(' · ')}</span>}
          {kept.length > 0 && <span>{t('target.kept', { files: kept.join(', ') })}</span>}
        </span>
      </span>
      <span className="h-acts">
        <Link to={libraryHarnessPath(rec.harness)} className="btn btn-quiet btn-small">
          {t('target.view')}
        </Link>
        <Link to={reviewPath(project.id, { op: 'apply', harness: rec.harness, target: node.target, ...(version ? { version } : {}) })} className="btn btn-small">
          <Plus {...ICON_SM} />
          {t(waiting ? 'target.useNow' : 'target.apply')}
        </Link>
      </span>
    </div>
  );
}

/**
 * The commands the applied harnesses set up. Claudio only offers them: "Use to verify" opens a new
 * orchestration with them in its verification, and nothing is verified until that form is launched.
 */
function ChecksOffer({ project, data }: { project: Project; data: ProjectHarnesses }) {
  const { t } = useTranslation('harness');
  const { checks } = useAppliedChecks(data.applications);
  if (checks.length === 0) return null;
  return (
    <section>
      <span className="section-label">{t('aside.checks')}</span>
      <span className="small muted">{t('aside.checksHint')}</span>
      {checks.map((check) => (
        <span key={check.command} className="item">
          <span className="mono">{check.command}</span>
          <span className={`h-faint h-item-end${check.harnesses.length === 1 ? ' mono' : ''}`}>{check.harnesses.length === 1 ? check.harnesses[0] : t('aside.checkFrom', { count: check.harnesses.length, n: formatNumber(check.harnesses.length) })}</span>
        </span>
      ))}
      <Link to={verifyChecksHref(project.id, checks.map((c) => c.command))} className="btn btn-small h-checks-use">
        {t('aside.useChecks')}
      </Link>
      <span className="small muted">{t('aside.useChecksNote')}</span>
    </section>
  );
}

function Aside({ project, data, facts }: { project: Project; data: ProjectHarnesses; facts: Facts }) {
  const { t } = useTranslation('harness');
  return (
    <aside className="h-aside" aria-label={t('aside.label')}>
      <ChecksOffer project={project} data={data} />
      {facts.libraries.length > 0 && (
        <section>
          <span className="section-label">{t('aside.libraries')}</span>
          {facts.libraries.map((library) => (
            <span key={library.url} className="item">
              <MiddleCut text={libraryName(library)} className="mono" />
              <span className="h-faint h-item-end">{library.public ? t('aside.public') : t('aside.private')}</span>
            </span>
          ))}
          <span className="small muted">{t('aside.wait')}</span>
        </section>
      )}
      <section>
        <span className="section-label">{t('aside.registry')}</span>
        <span className="item">
          <span className="mono">harnessed.lock.json</span>
        </span>
        <span className="small muted">{data.lock ? t('aside.registryBody', { count: data.applications.length, n: formatNumber(data.applications.length) }) : t('aside.registryNone')}</span>
      </section>
    </aside>
  );
}
