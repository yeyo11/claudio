import type { Project } from '@claudio/shared';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { Collapsible } from '@claudio/ui/components/controls';
import { EnvironmentPanel } from '../../components/EnvironmentPanel';
import { TabPanel, Tabs, useTabGroup } from '@claudio/ui/components/ui';
import { useDirtyKeys, useLeaveGuard } from '../../lib/dirty';
import { FilesTab } from '../config/FilesTab';
import { InstructionsTab } from '../config/InstructionsTab';
import { McpTab } from '../config/McpTab';
import { SettingsTab } from '../config/SettingsTab';
import { ProjectDecisions } from './ProjectDecisions';
import { ProjectGeneral } from './ProjectGeneral';
import { ProjectLessons } from './ProjectLessons';
import { ProjectTracker } from './ProjectTracker';
import { ProjectRuleCard } from '../accounts/ProjectRuleCard';
import { isEnrolled, useMeshStatus } from '../../lib/api/me';
import { useSharedProject } from '../../lib/api/sharing';
import { ShareTab } from './sharing/ShareTab';

// The ids double as the dirty keys the tabs register, which is what marks a section as unsaved
const SECTIONS = ['instructions', 'settings', 'mcp', 'files'] as const;

type SectionId = (typeof SECTIONS)[number];

// General is everything a project has; Compartir only a shared project's (decision 6.4 A)
const PANES = ['general', 'share'] as const;
type PaneId = (typeof PANES)[number];

/**
 * A project's settings: Claudio's own first (name, key prefix, modules, board limits), then the
 * Claude Code configuration that lives in the project: CLAUDE.md, settings, MCP servers and files.
 */
export function ProjectSettings({ project }: { project: Project }) {
  const { t } = useTranslation(['projects', 'config', 'sharedWork']);
  const [params, setParams] = useSearchParams();
  const shared = useSharedProject(project.id, isEnrolled(useMeshStatus().data));
  const paneGroup = useTabGroup();
  const pane: PaneId = shared ? (PANES.find((p) => p === params.get('pane')) ?? 'general') : 'general';
  const guard = useLeaveGuard();
  // Leaving General unmounts its forms: unsaved edits are asked about, as between its own sections
  const selectPane = (next: PaneId) =>
    void guard().then(
      (ok) =>
        ok &&
        setParams(
          (previous) => {
            const query = new URLSearchParams(previous);
            if (next === 'general') query.delete('pane');
            else query.set('pane', next);
            return query;
          },
          { replace: true },
        ),
    );
  if (!shared) return <GeneralSettings project={project} />;
  return (
    <>
      <div className="shared-panes">
      <Tabs
        label={t('sharedWork:settings.panes')}
        group={paneGroup}
        value={pane}
        tabs={PANES.map((p) => ({ id: p, label: t(`sharedWork:settings.${p}`) }))}
        onChange={selectPane}
      />
      </div>
      <TabPanel className="tab-panel shared-settings-pane" group={paneGroup} tab={pane}>
        {pane === 'share' ? <ShareTab shared={shared} /> : <GeneralSettings project={project} />}
      </TabPanel>
    </>
  );
}

/** What every project's settings hold: Claudio's own, then the Claude Code configuration in the project */
function GeneralSettings({ project }: { project: Project }) {
  const { t } = useTranslation(['projects', 'config']);
  const [params, setParams] = useSearchParams();
  const dirtyKeys = useDirtyKeys();
  const guard = useLeaveGuard();
  const scope = { projectId: project.id };
  const group = useTabGroup();

  const section: SectionId = SECTIONS.find((s) => s === params.get('section')) ?? 'instructions';
  const select = (next: SectionId) =>
    void guard().then(
      (ok) =>
        ok &&
        setParams(
          (previous) => {
            // The page's own `view` (and the project) stay; only the section changes
            const query = new URLSearchParams(previous);
            query.set('section', next);
            return query;
          },
          { replace: true },
        ),
    );

  return (
    <>
      <ProjectGeneral project={project} />
      <ProjectTracker project={project} />
      <ProjectDecisions project={project} />
      <ProjectLessons project={project} />
      <ProjectRuleCard project={project} />

      <div className="project-cli-head">
        <h2>{t('settings.cliTitle')}</h2>
        <span className="small muted">{t('settings.cliHint')}</span>
      </div>

      <Collapsible
        className="card fold-card"
        title={
          <>
            <span className="fold-card-title">{t('config:config.environment')}</span>
            <span className="small muted">{t('settings.environmentHint')}</span>
          </>
        }
      >
        <EnvironmentPanel cwd={project.path} />
      </Collapsible>

      <Tabs
        label={t('settings.sections')}
        group={group}
        value={section}
        tabs={SECTIONS.map((s) => ({ id: s, label: t(`config:config.tabs.${s}`), dirty: dirtyKeys.has(s) }))}
        onChange={select}
      />

      <TabPanel className="tab-panel" key={`${project.id}:${section}`} group={group} tab={section}>
        {section === 'instructions' && <InstructionsTab scope={scope} scopeKey={project.id} />}
        {section === 'settings' && (
          <SettingsTab scope={scope} scopeKey={project.id} filesHref="/?view=settings&section=files" />
        )}
        {section === 'mcp' && <McpTab scope={scope} />}
        {section === 'files' && <FilesTab scope={scope} />}
      </TabPanel>
    </>
  );
}
