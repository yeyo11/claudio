import type { ProjectModule } from '@claudio/shared';

/**
 * A project's own tabs, each at `/?view=<id>`, in the order the strip draws them after Resumen (the
 * dashboard, which has no `view`).
 */
export const PROJECT_VIEWS = ['board', 'people', 'channel', 'my-devices', 'team', 'documents', 'memory', 'resources', 'harness', 'worktrees', 'settings'] as const;

export type ProjectViewId = (typeof PROJECT_VIEWS)[number];

/**
 * The module a tab belongs to: it exists only while that module is on. The others are always there;
 * Personas too, since a local project is where sharing starts (decision 8.1 B).
 */
export const VIEW_MODULE: Partial<Record<ProjectViewId, ProjectModule>> = { board: 'board', team: 'team', documents: 'documents', memory: 'memory' };

export const asProjectView = (value: string | null): ProjectViewId | null => PROJECT_VIEWS.find((id) => id === value) ?? null;

/**
 * The tabs a project with these modules shows. Canal, the channel of a shared project
 * (docs/mesh-channel.md), is there only while the project is shared; Arneses, for a project that
 * is a git repository, since a harness is written to a branch (docs/plans/harnesses.md §10.3).
 * Mis dispositivos, the private space between the person's own devices (docs/my-devices-channel.md),
 * for a git project on an enrolled device whose person has another device (`mine`), shared or not:
 * beside Canal when it is shared, on its own when it is not.
 */
export function projectViews(modules: readonly ProjectModule[], shared = false, git = false, mine = false): ProjectViewId[] {
  return PROJECT_VIEWS.filter((id) => {
    if (id === 'channel') return shared;
    if (id === 'my-devices') return mine && git;
    if (id === 'harness') return git;
    const module = VIEW_MODULE[id];
    return module === undefined || modules.includes(module);
  });
}

/**
 * `?tab=` is what the page used before it was a dashboard, and links to it live in bookmarks and in
 * other pages: its values that are still screens become `?view=`, `activity` (now the dashboard
 * itself) is dropped. The rest of the query, the section and the project, is kept. `null` when
 * there is nothing to redirect.
 */
export function legacyTabRedirect(params: URLSearchParams): string | null {
  const tab = params.get('tab');
  if (tab === null) return null;
  const next = new URLSearchParams(params);
  next.delete('tab');
  const view = asProjectView(tab);
  if (view && !next.has('view')) next.set('view', view);
  const query = next.toString();
  return query ? `?${query}` : '';
}
