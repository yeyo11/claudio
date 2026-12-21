import type { Milestone, WorkItemAssignee, WorkItemPriority, WorkItemRef, WorkItemStatus, WorkItemType } from '@claudio/shared';
import { useTranslation } from 'react-i18next';
import { useMilestones, useProjects, useTeam, useWorkItemList } from '../../../api';
import { nameHue } from '@claudio/ui/components/icons';
import { formatList } from '@claudio/ui/lib/format';
import { PersonFace, usePersonView } from './people';
import { isEnrolled, useMeshStatus } from '../../../lib/api/me';
import { useSharedProject } from '../../../lib/api/sharing';
import { PriorityMark, WorkItemStatusIcon, WorkItemTypeIcon } from '../../../components/work-item-icons';
import { WORK_ITEM_COLUMNS, WORK_ITEM_PRIORITY_META, WORK_ITEM_TYPE_META } from '../../../lib/work-items';
import { RoleAvatar, useRoleName } from '../../team/RoleAvatar';
import type { PickerOption } from './Picker';

/**
 * The options of each field a work item is edited through, drawn with the marks the board draws,
 * shared by the item's page and the New task form so both offer the same choices the same way.
 */

/** Stands for "none" in a picker, whose values are strings and never empty */
export const NONE = '__none__';

export function useStatusOptions(): PickerOption<WorkItemStatus>[] {
  const { t } = useTranslation('tasks');
  return WORK_ITEM_COLUMNS.map((column) => ({
    value: column.status,
    label: (
      <span className="workitem-option">
        <WorkItemStatusIcon status={column.status} decorative />
        {t(column.label)}
      </span>
    ),
  }));
}

export function usePriorityOptions(): PickerOption<WorkItemPriority>[] {
  const { t } = useTranslation('tasks');
  return WORK_ITEM_PRIORITY_META.map((meta) => ({
    value: meta.priority,
    label: (
      <span className="workitem-option">
        <PriorityMark priority={meta.priority} />
        {t(meta.label)}
      </span>
    ),
  }));
}

/** `offered` is the project's list of types (its board settings); the current type stays offered even if it left the list. */
export function useTypeOptions(offered?: readonly WorkItemType[], current?: WorkItemType): PickerOption<WorkItemType>[] {
  const { t } = useTranslation('tasks');
  return WORK_ITEM_TYPE_META.filter((meta) => !offered?.length || offered.includes(meta.type) || meta.type === current).map((meta) => ({
    value: meta.type,
    label: (
      <span className="workitem-option">
        <WorkItemTypeIcon type={meta.type} decorative />
        {t(meta.label)}
      </span>
    ),
  }));
}

// ---------- assignee ----------

/**
 * An assignee as a picker value: `none`, `person` (the person here), `person:<id>` (another member of
 * a shared project), or `role:<role>` (the API's filter spells it the same)
 */
export const assigneeValue = (assignee: WorkItemAssignee | null): string =>
  assignee ? (assignee.kind === 'role' ? `role:${assignee.role}` : assignee.person ? `person:${assignee.person}` : 'person') : NONE;

export const assigneeOf = (value: string): WorkItemAssignee | null =>
  value === 'person'
    ? { kind: 'person' }
    : value.startsWith('person:')
      ? { kind: 'person', person: value.slice(7) }
      : value.startsWith('role:')
        ? { kind: 'role', role: value.slice(5) }
        : null;

/**
 * The assignee picker of an item, which holds several (decision 6.1): every current assignee checked,
 * the person here as `person` whatever id they carry, and a pick that adds or takes off one of them
 * and writes the whole list, so nobody else is dropped. "No assignee" clears it.
 */
export function useAssigneesPick(assignees: readonly WorkItemAssignee[]): { checked: (value: string) => boolean; next: (value: string) => WorkItemAssignee[] } {
  const view = usePersonView();
  const values = assignees.map((a) => (a.kind === 'person' && view(a.person).me ? 'person' : assigneeValue(a)));
  return {
    checked: (value) => (value === NONE ? values.length === 0 : values.includes(value)),
    next: (value) => {
      if (value === NONE) return [];
      const at = values.indexOf(value);
      if (at >= 0) return assignees.filter((_, i) => i !== at);
      const added = assigneeOf(value);
      return added ? [...assignees, added] : [...assignees];
    },
  };
}

/**
 * A person's round monogram (another member's in their own hue), a role's squircle (as the board
 * draws it), or an empty dashed ring for nobody.
 */
export function AssigneeMark({ assignee }: { assignee: WorkItemAssignee | null }) {
  const view = usePersonView();
  if (!assignee) return <span className="workitem-assignee-none" aria-hidden />;
  // Always drawn beside the assignee's name, which says who it is
  if (assignee.kind === 'role') return <RoleAvatar role={assignee.role} size="sm" decorative />;
  return <PersonFace view={view(assignee.person)} size={18} />;
}

/** An assignee in words: the person's name, another member's, a role's display name, or "no assignee". */
export function useAssigneeName(): (assignee: WorkItemAssignee | null) => string {
  const { t } = useTranslation('workItem');
  const roleName = useRoleName();
  const view = usePersonView();
  return (assignee) => (!assignee ? t('fields.noAssignee') : assignee.kind === 'person' ? view(assignee.person).label : roleName(assignee.role));
}

/** Everyone an item is assigned to, in words: "Ana, Rubén y Yeyo", or "no assignee" */
export function useAssigneesName(): (assignees: readonly WorkItemAssignee[]) => string {
  const one = useAssigneeName();
  return (assignees) => (assignees.length ? formatList(assignees.map((a) => one(a))) : one(null));
}

/**
 * Every assignee's mark, overlapped as the board stacks them (decision 6.1 C), and every name: an
 * item of a shared project may have several, and each is named, never only the first.
 */
export function AssigneesValue({ assignees }: { assignees: readonly WorkItemAssignee[] }) {
  const names = useAssigneesName()(assignees);
  return (
    <>
      <span className="workitem-assignee-marks" aria-hidden>
        {assignees.length === 0 ? (
          <AssigneeMark assignee={null} />
        ) : (
          assignees.map((a, i) => <AssigneeMark key={`${assigneeValue(a)}-${i}`} assignee={a} />)
        )}
      </span>
      <span className={assignees.length ? 'workitem-assignee-names' : 'workitem-assignee-names muted'}>{names}</span>
    </>
  );
}

/**
 * Nobody, the person, the members already assigned in a shared project, and each member of the
 * project's team while its Team module is on (decision 13 of the ecosystem plan). A role already set
 * stays pickable after its member left the team.
 */
export function useAssigneeOptions(current: readonly WorkItemAssignee[], projectId: string | null): PickerOption<string>[] {
  const { t } = useTranslation('workItem');
  const roleName = useRoleName();
  const view = usePersonView();
  const project = useProjects(false).data?.find((p) => p.id === projectId);
  const team = useTeam(project?.modules.includes('team') ? project.id : null).data;
  const shared = useSharedProject(projectId, isEnrolled(useMeshStatus().data));
  const me = view(null);
  const options: PickerOption<string>[] = [
    {
      value: NONE,
      label: (
        <span className="workitem-option">
          <AssigneeMark assignee={null} />
          {t('fields.noAssignee')}
        </span>
      ),
    },
    {
      value: 'person',
      label: (
        <span className="workitem-option">
          <AssigneeMark assignee={{ kind: 'person' }} />
          {me.label}
        </span>
      ),
    },
  ];
  // A shared project's other members who write, then anyone already assigned who no longer does (a
  // viewer, a removed member), so each can be taken off and put back from here
  const others = [
    ...(shared?.members ?? []).filter((m) => !m.me && (m.role === 'owner' || m.role === 'member')).map((m) => m.person),
    ...current.flatMap((a) => (a.kind === 'person' && a.person ? [a.person] : [])),
  ];
  for (const person of new Set(others)) {
    if (view(person).me) continue;
    const a: WorkItemAssignee = { kind: 'person', person };
    options.push({
      value: assigneeValue(a),
      label: (
        <span className="workitem-option">
          <AssigneeMark assignee={a} />
          {view(person).name}
        </span>
      ),
    });
  }
  const roles = (team?.members ?? []).map((member) => member.role);
  for (const a of current) if (a.kind === 'role' && !roles.includes(a.role)) roles.push(a.role);
  for (const role of roles) {
    const assignee: WorkItemAssignee = { kind: 'role', role };
    options.push({
      value: assigneeValue(assignee),
      label: (
        <span className="workitem-option">
          <AssigneeMark assignee={assignee} />
          {roleName(role)}
        </span>
      ),
    });
  }
  return options;
}

// ---------- epic and milestone ----------

/** The epic's diamond alone, in its own hue, for a field too narrow for the whole label */
export function EpicDot({ epic }: { epic: Pick<WorkItemRef, 'id'> }) {
  return <span className="workitem-epic workitem-epic-dot" style={{ '--hue': nameHue(epic.id) } as React.CSSProperties} aria-hidden />;
}

/** The project's epics to put an item under; never the item itself. */
export function useEpicOptions(projectId: string | null, exclude?: string): { options: PickerOption<string>[]; epics: WorkItemRef[] } {
  const { t } = useTranslation('workItem');
  const list = useWorkItemList(projectId, { type: ['epic'] }, projectId !== null);
  const epics = (list.data ?? []).filter((epic) => epic.id !== exclude);
  return {
    epics,
    options: [
      { value: NONE, label: <span className="workitem-option muted">{t('fields.noEpic')}</span> },
      ...epics.map((epic) => ({
        value: epic.id,
        label: (
          <span className="workitem-option">
            <EpicDot epic={epic} />
            {epic.title}
            <span className="workitem-key">{epic.key}</span>
          </span>
        ),
      })),
    ],
  };
}

/** The open milestones, plus the item's own if it was closed since. */
export function useMilestoneOptions(projectId: string | null, current: string | null): { options: PickerOption<string>[]; milestones: Milestone[] } {
  const { t } = useTranslation('workItem');
  const query = useMilestones(projectId);
  const milestones = query.data ?? [];
  return {
    milestones,
    options: [
      { value: NONE, label: <span className="workitem-option muted">{t('fields.noMilestone')}</span> },
      ...milestones.filter((m) => m.state === 'open' || m.id === current).map((m) => ({ value: m.id, label: <span className="workitem-option milestone-name">{m.name}</span> })),
    ],
  };
}

/** A milestone's bar: done in ok, in flight neutral, the rest as track. No dates. */
export function MilestoneBar({ milestone, width = 64 }: { milestone: Milestone; width?: number }) {
  const { total, done, byStatus } = milestone.progress;
  const doing = byStatus.in_progress + byStatus.in_review;
  // design-lint-ok: a CSS width, not a number shown to anyone
  const share = (n: number) => (total ? `${(n / total) * 100}%` : '0%');
  return (
    <span className="milestone-bar" style={{ width }} aria-hidden>
      <i className="done" style={{ width: share(done) }} />
      <i className="doing" style={{ width: share(doing) }} />
    </span>
  );
}
