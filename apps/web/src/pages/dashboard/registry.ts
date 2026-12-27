/**
 * Every widget a dashboard can show. A widget is a type in this list and nothing else: the page
 * knows no widget by name, it draws the layout it is given (see `layout.ts`). Adding a widget is a
 * definition here plus its component; editing and storing a layout per project will read the same
 * list to offer what can be added.
 */
import type { Project, ProjectModule, WidgetType } from '@claudio/shared';
import type { ComponentType } from 'react';
import { lazyChunk } from '@claudio/ui/lib/chunks';
import { WidgetGone } from './WidgetBoundary';
import { layoutOf, validateLayout, type DashboardLayout, type DashboardScope, type WidgetRule, type WidgetScope, type WidgetSize } from './layout';

export interface WidgetProps {
  /** The project the dashboard is about; `null` on All projects */
  project: Project | null;
  size: WidgetSize;
  config?: Record<string, unknown>;
  /** The widget's heading, already translated from its `titleKey` */
  title: string;
  /** Unique on the page, for the ids a widget's heading and regions need */
  id: string;
}

export type WidgetArea = 'top' | 'main' | 'side';

export interface WidgetDefinition extends WidgetRule {
  type: WidgetType;
  /** Under the `home` namespace */
  titleKey: `widgets.${WidgetType}.title`;
  sizes: readonly WidgetSize[];
  defaultSize: WidgetSize;
  scope: WidgetScope;
  /**
   * Where the page puts it: the strip of figures under the hero, the wide column of live work, or
   * the narrow one beside it. It belongs to the type, not to a stored layout, so a layout cannot
   * put a table where only a tile fits.
   */
  area: WidgetArea;
  /** The project modules it reads; without them it draws nothing, and edit mode says why */
  needs?: readonly ProjectModule[];
  /**
   * Draws the widget, frame included, or nothing at all when it has nothing to say (the grid drops
   * an empty cell). Lazy: the widgets that share a module load together, the heavy ones on their own.
   * A chunk that would not load draws `WidgetGone` in the cell instead of failing it (`lazyChunk`).
   */
  component: ComponentType<WidgetProps>;
}

/** The names a widget module exports that are widgets (a module also exports the pieces they share) */
type WidgetsOf<M> = { [K in keyof M]: M[K] extends ComponentType<WidgetProps> ? K : never }[keyof M];

const widget = (load: () => Promise<ComponentType<WidgetProps>>): ComponentType<WidgetProps> => lazyChunk(load, WidgetGone);

const live = <K extends WidgetsOf<typeof import('./widgets/live')>>(name: K) =>
  widget(() => import('./widgets/live').then((m) => m[name]));
const pulse = <K extends WidgetsOf<typeof import('./widgets/pulse')>>(name: K) =>
  widget(() => import('./widgets/pulse').then((m) => m[name]));
const usage = <K extends WidgetsOf<typeof import('./widgets/usage')>>(name: K) =>
  widget(() => import('./widgets/usage').then((m) => m[name]));
const project = <K extends WidgetsOf<typeof import('./widgets/project')>>(name: K) =>
  widget(() => import('./widgets/project').then((m) => m[name]));

export const WIDGETS: readonly WidgetDefinition[] = [
  { type: 'kpis', titleKey: 'widgets.kpis.title', sizes: ['l'], defaultSize: 'l', scope: 'both', area: 'top', component: pulse('KpisWidget') },
  { type: 'limits', titleKey: 'widgets.limits.title', sizes: ['s'], defaultSize: 's', scope: 'both', area: 'top', component: pulse('LimitsWidget') },
  { type: 'machine', titleKey: 'widgets.machine.title', sizes: ['s'], defaultSize: 's', scope: 'both', area: 'top', component: widget(() => import('./widgets/machine').then((m) => m.MachineWidget)) },
  { type: 'now', titleKey: 'widgets.now.title', sizes: ['l', 'full'], defaultSize: 'full', scope: 'both', area: 'main', component: live('NowWidget') },
  { type: 'orchestrations', titleKey: 'widgets.orchestrations.title', sizes: ['m', 'l', 'full'], defaultSize: 'l', scope: 'both', area: 'main', component: live('OrchestrationsWidget') },
  { type: 'pickUp', titleKey: 'widgets.pickUp.title', sizes: ['m', 'l', 'full'], defaultSize: 'm', scope: 'both', area: 'main', component: live('PickUpWidget') },
  { type: 'today', titleKey: 'widgets.today.title', sizes: ['m', 'l'], defaultSize: 'm', scope: 'both', area: 'side', component: usage('TodayWidget') },
  { type: 'schedules', titleKey: 'widgets.schedules.title', sizes: ['s', 'm'], defaultSize: 's', scope: 'both', area: 'side', component: live('SchedulesWidget') },
  { type: 'projects', titleKey: 'widgets.projects.title', sizes: ['m', 'l', 'full'], defaultSize: 'l', scope: 'global', area: 'side', component: live('ProjectsWidget') },
  { type: 'quickStart', titleKey: 'widgets.quickStart.title', sizes: ['m', 'l', 'full'], defaultSize: 'l', scope: 'project', area: 'main', component: widget(() => import('./widgets/QuickStart').then((m) => m.default)) },
  { type: 'memory', titleKey: 'widgets.memory.title', sizes: ['s', 'm', 'l'], defaultSize: 's', scope: 'project', area: 'side', component: project('MemoryWidget') },
  { type: 'worktrees', titleKey: 'widgets.worktrees.title', sizes: ['s', 'm', 'l'], defaultSize: 's', scope: 'project', area: 'side', component: project('WorktreesWidget') },
  { type: 'resources', titleKey: 'widgets.resources.title', sizes: ['s', 'm'], defaultSize: 's', scope: 'project', area: 'side', component: project('ResourcesWidget') },
  { type: 'flows', titleKey: 'widgets.flows.title', sizes: ['m', 'l', 'full'], defaultSize: 'm', scope: 'project', area: 'main', needs: ['team', 'board'], component: widget(() => import('./widgets/flows').then((m) => m.FlowsWidget)) },
  { type: 'documents', titleKey: 'widgets.documents.title', sizes: ['m', 'l', 'full'], defaultSize: 'm', scope: 'project', area: 'main', needs: ['documents'], component: widget(() => import('./widgets/documents').then((m) => m.DocumentsWidget)) },
  { type: 'forYou', titleKey: 'widgets.forYou.title', sizes: ['m', 'l', 'full'], defaultSize: 'full', scope: 'both', area: 'main', component: widget(() => import('./widgets/forYou').then((m) => m.ForYouWidget)) },
  { type: 'export', titleKey: 'widgets.export.title', sizes: ['m', 'l', 'full'], defaultSize: 'full', scope: 'project', area: 'main', component: project('ExportWidget') },
];

const BY_TYPE = new Map<string, WidgetDefinition>(WIDGETS.map((widget) => [widget.type, widget]));

export const widgetDefinition = (type: string): WidgetDefinition | undefined => BY_TYPE.get(type);

/** The modules a widget needs that this project has off: what edit mode names instead of an empty frame. */
export const missingModules = (definition: WidgetDefinition, project: Project | null): ProjectModule[] =>
  project ? (definition.needs ?? []).filter((module) => !project.modules.includes(module)) : [];

/*
 * The order a person reads in: what is live, then what to pick up, then the project's own things.
 * Orchestrations are part of "In progress" now, so their own widget is only for a stored layout;
 * so is Quick start, since the header's New chat and the phone's FAB already start a chat here.
 */
// For you (decision 7.1 A) is among the first things seen: it leads the wide column, just under the
// stat tiles and above "In progress"; it draws nothing while nothing waits, so a Home with nothing owed looks as it did
const DEFAULT_TYPES: Record<DashboardScope, readonly WidgetType[]> = {
  project: ['forYou', 'now', 'pickUp', 'flows', 'documents', 'export', 'kpis', 'limits', 'machine', 'today', 'schedules', 'memory', 'worktrees', 'resources'],
  global: ['forYou', 'now', 'pickUp', 'kpis', 'limits', 'machine', 'today', 'projects', 'schedules'],
};

/** The areas in the order the page draws them: the figures on top, then the two columns. */
export const WIDGET_AREAS: readonly WidgetArea[] = ['top', 'main', 'side'];

/** The layout this version ships: a Home shows it until its person stores one of their own. */
export function defaultLayout(scope: DashboardScope): DashboardLayout {
  const layout = layoutOf(DEFAULT_TYPES[scope], WIDGETS, scope);
  // Pick up again keeps the width it always had in the wide column, where a half-width one would
  // leave a gap beside it; the person can still narrow it
  return { ...layout, widgets: layout.widgets.map((widget) => (widget.type === 'pickUp' ? { ...widget, size: 'full' } : widget)) };
}

/** A stored (or any) layout, reduced to what this version can draw; the default when it is not a layout. */
export function resolveLayout(input: unknown, scope: DashboardScope): DashboardLayout {
  return validateLayout(input, WIDGETS, scope) ?? defaultLayout(scope);
}
