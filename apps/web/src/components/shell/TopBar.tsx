import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink } from 'react-router-dom';
import { AssistantCrumbs, assistantProjectOf } from '../../pages/assistant/crumbs';
import { asProjectView } from '../../pages/dashboard/views';
import { HarnessReviewCrumbs, harnessReviewProjectOf } from '../../pages/home/harness/crumbs';
import { useProjectScope } from '../../lib/project-scope';
import type { LiveSummary } from '../../lib/shell-live';
import { normalizeKey, TASKS_PATH } from '../../lib/work-items';
import { CommandPaletteTrigger } from '../CommandPalette';
import type { MenuItem } from '@claudio/ui/components/controls/Menu';
import { BrandMark } from '@claudio/ui/components/icons';
import { NotificationBell } from '../Notifications';
import { ProjectSelector } from '../ProjectSelector';
import { useDevicesChoice } from '../../lib/devices-choice';
import { DeviceSwitcher } from '../devices/DeviceSwitcher';
import { SplitButton } from '@claudio/ui/components/SplitButton';
import { LiveChip } from './live';
import { TeamCrumbs } from './TeamCrumbs';

/**
 * The top bar: the project scope as the crumb's root, where the page is below it, and what is live,
 * the bell and "New chat ▾". A phone's detail screens drop it for their own header (hidesTopBar).
 */
export function TopBar({
  pathname,
  search,
  projectsLabel,
  currentLabel,
  live,
  startEntries,
  onNewChat,
}: {
  pathname: string;
  search: string;
  projectsLabel: string;
  /** The current section's name, from the sidebar */
  currentLabel: string | undefined;
  live: LiveSummary & { any: boolean };
  startEntries: MenuItem[];
  onNewChat: () => void;
}) {
  const { t } = useTranslation(['components', 'home']);
  const { project } = useProjectScope();
  // A list of every device belongs to no project: a project is one device's (docs/devices-ui.md)
  const everyDevice = useDevicesChoice().all;
  // A project's page reads "Projects / <name> / <tab>", as every project tab of the reference does.
  // A tab its modules hide lands on Summary, so the crumb may name it for a moment before that
  const projectTab = pathname === '/' && project ? (asProjectView(new URLSearchParams(search).get('view')) ?? 'summary') : null;
  const assistantProject = assistantProjectOf(pathname);
  const harnessProject = harnessReviewProjectOf(pathname);
  // A work item's page, and the review of its changes, add its key to the crumb: "Tasks / AGN-12"
  const taskKey = pathname.startsWith(`${TASKS_PATH}/`) ? normalizeKey(decodeURIComponent(pathname.slice(TASKS_PATH.length + 1).split('/')[0] ?? '')) : null;
  // In the desktop app this bar is also the window's title bar (lib/desktop.ts, styles/shell.css)
  return (
    <header className="topbar">
      {/* A phone has no sidebar, so the bar carries the mark that leads home */}
      <NavLink to="/" className="brand topbar-brand" aria-label="Claudio">
        <BrandMark size={28} />
      </NavLink>
      {/* The scope is the crumb's root: every page below it is about that project */}
      <div className="crumbs">
        {/* The device first (decision 2.1 A): which machine the page writes to. It draws its own separator */}
        <DeviceSwitcher />
        {!everyDevice && (
          <>
            <ProjectSelector />
            <span className="crumb-sep" aria-hidden>
              /
            </span>
          </>
        )}
        {projectTab && project ? (
          <>
            {/* Only the project's name gives way, and it carries its whole (I3); the words around it keep theirs */}
            <Link to="/projects" className="crumb-page muted">
              {projectsLabel}
            </Link>
            <span className="crumb-sep" aria-hidden>
              /
            </span>
            <span className="crumb-page muted ellipsis" title={project.name}>
              {project.name}
            </span>
            <span className="crumb-sep" aria-hidden>
              /
            </span>
            {projectTab === 'team' ? <TeamCrumbs projectId={project.id} search={search} /> : <span className="crumb-page">{t(`home:tabs.${projectTab}`)}</span>}
          </>
        ) : assistantProject ? (
          <AssistantCrumbs projectId={assistantProject} projectsLabel={projectsLabel} />
        ) : harnessProject ? (
          <HarnessReviewCrumbs projectId={harnessProject} projectsLabel={projectsLabel} />
        ) : taskKey ? (
          <>
            <Link to={TASKS_PATH} className="crumb-page muted ellipsis">
              {currentLabel}
            </Link>
            <span className="crumb-sep" aria-hidden>
              /
            </span>
            <span className="crumb-page mono">{taskKey}</span>
          </>
        ) : (
          <span className="crumb-page ellipsis">{currentLabel ?? 'Claudio'}</span>
        )}
      </div>
      <div className="topbar-actions">
        <CommandPaletteTrigger className="topbar-search" />
        <LiveChip live={live} />
        <NotificationBell />
        <SplitButton className="topbar-new" label={t('shell.newChat')} icon={Plus} onClick={onNewChat} entries={startEntries} />
      </div>
    </header>
  );
}
