import type { WorkItemDetail } from '@claudio/shared';
import { ChevronLeft } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useWorkItemChanges } from '../../../api';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { ICON } from '@claudio/ui/components/icons';
import { EpicLabel, PriorityMark, WorkItemKey, WorkItemStatusIcon, WorkItemTypeIcon } from '../../../components/work-item-icons';
import { Segmented } from '@claudio/ui/components/ui';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { columnMeta, priorityMeta } from '../../../lib/work-items';
import { Activity, CommentBox, useItemRuns } from './Activity';
import { Changes } from './Changes';
import { Criteria } from './Criteria';
import { DecisionMark } from '../../../components/DecisionMark';
import { Description, Title } from './Description';
import { ItemDocuments } from './Documents';
import {
  AssigneesValue,
  NONE,
  useAssigneesPick,
  useAssigneeOptions,
  useEpicOptions,
  useMilestoneOptions,
  usePriorityOptions,
  useStatusOptions,
  useTypeOptions,
} from './fields';
import { useItemActions, useMoveItem, type ItemActions } from './hooks';
import { IssueChips, Issues } from './Issues';
import { Links } from './Links';
import { Picker } from './Picker';
import { PullRequestState } from './PullRequest';
import { useRefreshPullRequestOnOpen } from '../board/PullRequest';
import { FieldName, LabelsEditor, Properties } from './Properties';
import { Relations } from './Relations';
import { RunState } from './RunState';
import { WaitingBadge, WaitingState } from './Waiting';
import { CopyLink, ItemMenu, StatusBadge, useBackPath, useItemButtons, type ItemVariant } from './ViewHead';
import { ReadOnlyLine, ReadOnlyProvider, useSharedAccess, type SharedAccess } from '../board/shared';

export type { ItemVariant } from './ViewHead';

// ---------- desktop: the page and the panel ----------

function Wide({ item, actions, variant, access }: { item: WorkItemDetail; actions: ItemActions; variant: ItemVariant; access: SharedAccess }) {
  const { t } = useTranslation('workItem');
  const buttons = useItemButtons(item, actions);
  const back = useBackPath();
  const head = (
    <div className="workitem-head">
      {variant === 'page' && (
        <Tooltip content={t('actions.back')}>
          <Link to={back} className="icon-btn workitem-back" aria-label={t('actions.back')}>
            <ChevronLeft {...ICON} />
          </Link>
        </Tooltip>
      )}
      <WorkItemTypeIcon type={item.type} large />
      {/* The panel names the key in its own title already */}
      {variant === 'page' && <WorkItemKey value={item.key} boxed />}
      <StatusBadge item={item} />
      <WaitingBadge item={item} />
      <DecisionMark subjectKind="work_item" subjectId={item.id} />
      <span className="grow" />
      <CopyLink item={item} />
      <ItemMenu item={item} variant={variant} withCopy={false} />
      {buttons.done}
      {buttons.work}
    </div>
  );
  const main = (
    <>
      {head}
      <ReadOnlyLine access={access} />
      {buttons.refusal}
      <WaitingState item={item} actions={actions} />
      <RunState item={item} />
      <PullRequestState item={item} />
      <Issues item={item} />
      <div className="workitem-heading">
        <Title item={item} actions={actions} />
        <IssueChips item={item} />
        <Description item={item} actions={actions} />
      </div>
      <Criteria item={item} actions={actions} />
      <Relations
        itemId={item.id}
        projectId={item.projectId}
        relations={item.relations}
        onAdd={(type, other) => actions.relate.mutate({ type, itemId: other.id })}
        onRemove={(otherId) => actions.unrelate.mutate(otherId)}
      />
    </>
  );
  const side = (
    <>
      <Properties item={item} actions={actions} />
      <Links item={item} />
      <ItemDocuments item={item} />
      <Changes item={item} />
    </>
  );
  if (variant === 'panel') {
    return (
      <div className="workitem-layout is-panel">
        {main}
        <div className="workitem-side">{side}</div>
        <Activity item={item} actions={actions} />
        {buttons.dialog}
      </div>
    );
  }
  return (
    <div className="workitem-layout">
      <div className="workitem-main">
        {main}
        <Activity item={item} actions={actions} />
      </div>
      <aside className="workitem-side" aria-label={t('props.label')}>
        {side}
      </aside>
      {buttons.dialog}
    </div>
  );
}

// ---------- phone ----------

type Section = 'detail' | 'activity' | 'changes';

function Narrow({ item, actions, access }: { item: WorkItemDetail; actions: ItemActions; access: SharedAccess }) {
  const { t } = useTranslation('workItem');
  const { t: tt } = useTranslation('tasks');
  const [section, setSection] = useState<Section>('detail');
  const buttons = useItemButtons(item, actions);
  const move = useMoveItem(item, actions);
  const back = useBackPath();
  const statuses = useStatusOptions();
  const priorities = usePriorityOptions();
  const types = useTypeOptions(undefined, item.type);
  const assignees = useAssigneeOptions(item.assignees, item.projectId);
  const assigneesPick = useAssigneesPick(item.assignees);
  const epics = useEpicOptions(item.projectId, item.id);
  const milestones = useMilestoneOptions(item.projectId, item.milestoneId);
  const milestone = milestones.milestones.find((m) => m.id === item.milestoneId) ?? null;
  const changes = useWorkItemChanges(item.id);
  const summary = changes.data?.summary;
  const changed = summary ? new Set([...summary.files, ...summary.uncommitted].map((f) => f.path)).size : 0;
  const { retries } = useItemRuns(item);

  return (
    <div className="workitem-layout is-phone">
      <header className="workitem-mhead">
        <Link to={back} className="icon-btn workitem-back" aria-label={t('actions.back')}>
          <ChevronLeft {...ICON} />
        </Link>
        <Picker
          label={t('fields.type')}
          value={item.type}
          options={types.map((option) => (option.value === 'epic' && item.epicId ? { ...option, disabled: true, reason: t('fields.epicUnderEpic') } : option))}
          onPick={(type) => actions.update.mutate({ type })}
          trigger={
            <button type="button" className="icon-btn" aria-label={t('fields.typeIs', { type: tt(`type.${item.type}`) })}>
              <WorkItemTypeIcon type={item.type} large decorative />
            </button>
          }
        />
        <WorkItemKey value={item.key} boxed />
        <WaitingBadge item={item} />
        <span className="grow" />
        <ItemMenu item={item} variant="page" withCopy />
      </header>
      <div className="workitem-mbody">
        <ReadOnlyLine access={access} />
        <Title item={item} actions={actions} />
        <IssueChips item={item} />
        <div className="workitem-chips">
          <Picker
            label={t('fields.status')}
            value={item.status}
            options={statuses}
            onPick={move}
            trigger={
              <button type="button" className="chip workitem-chip">
                <FieldName field={t('fields.status')} />
                <WorkItemStatusIcon status={item.status} decorative />
                {tt(columnMeta(item.status).label)}
              </button>
            }
          />
          <Picker
            label={t('fields.priority')}
            value={item.priority}
            options={priorities}
            onPick={(priority) => actions.update.mutate({ priority })}
            trigger={
              <button type="button" className="chip workitem-chip">
                <FieldName field={t('fields.priority')} />
                <PriorityMark priority={item.priority} />
                {tt(priorityMeta(item.priority).label)}
              </button>
            }
          />
          <Picker
            label={t('fields.assignee')}
            value={null}
            checked={assigneesPick.checked}
            options={assignees}
            onPick={(value) => actions.update.mutate({ assignees: assigneesPick.next(value) })}
            trigger={
              <button type="button" className="chip workitem-chip">
                <FieldName field={t('fields.assignee')} />
                <AssigneesValue assignees={item.assignees} />
              </button>
            }
          />
        </div>
        <div className="workitem-facts">
          {item.type !== 'epic' && (
            <Picker
              label={t('fields.epic')}
              value={item.epicId ?? NONE}
              options={epics.options}
              onPick={(value) => actions.update.mutate({ epicId: value === NONE ? null : value })}
              trigger={
                <button type="button" className="workitem-fact">
                  <FieldName field={t('fields.epic')} />
                  {item.epic ? <EpicLabel epic={item.epic} /> : <span className="muted">{t('fields.noEpic')}</span>}
                </button>
              }
            />
          )}
          <Picker
            label={t('fields.milestone')}
            value={item.milestoneId ?? NONE}
            options={milestones.options}
            onPick={(value) => actions.update.mutate({ milestoneId: value === NONE ? null : value })}
            trigger={
              <button type="button" className="workitem-fact">
                <FieldName field={t('fields.milestone')} />
                {milestone ? <span className="milestone-name">{milestone.name}</span> : <span className="muted">{t('fields.noMilestone')}</span>}
              </button>
            }
          />
          <LabelsEditor labels={item.labels} onChange={(labels) => actions.update.mutate({ labels })} />
        </div>
        <Segmented<Section>
          label={t('sections.label')}
          value={section}
          onChange={setSection}
          options={[
            { value: 'detail', label: t('sections.detail') },
            {
              value: 'activity',
              label: (
                <>
                  {t('sections.activity')} <span className="segment-count">{item.history.length + retries.length + item.comments.length}</span>
                </>
              ),
            },
            {
              value: 'changes',
              label: (
                <>
                  {t('sections.changes')} <span className="segment-count">{changed}</span>
                </>
              ),
            },
          ]}
        />
        {section === 'detail' && (
          <>
            {buttons.refusal}
            <WaitingState item={item} actions={actions} />
            <RunState item={item} />
            <PullRequestState item={item} />
            <Issues item={item} />
            <Description item={item} actions={actions} />
            <Criteria item={item} actions={actions} compact />
            <Relations
              itemId={item.id}
              projectId={item.projectId}
              relations={item.relations}
              onAdd={(type, other) => actions.relate.mutate({ type, itemId: other.id })}
              onRemove={(otherId) => actions.unrelate.mutate(otherId)}
              compact
            />
            <Links item={item} />
            <ItemDocuments item={item} />
          </>
        )}
        {section === 'activity' && <Activity item={item} actions={actions} compact />}
        {section === 'changes' && <Changes item={item} compact />}
      </div>
      {/* An item that takes no writes now may leave the foot with nothing to hold */}
      {(section === 'activity' ? !access.why : Boolean(buttons.done || buttons.work)) && (
        <div className="workitem-mfoot">
          {section === 'activity' ? (
            <CommentBox actions={actions} compact />
          ) : (
            <>
              {buttons.done}
              {buttons.work}
            </>
          )}
        </div>
      )}
      {buttons.dialog}
    </div>
  );
}

/**
 * A work item, whole: key and title, its fields edited in place, the description, the acceptance
 * checklist, relations, the chats and orchestrations that worked on it, what changed in its
 * worktree, and its activity. The page at `/tasks/:key` and the board's panel both draw this.
 */
export function WorkItemView({ item, variant }: { item: WorkItemDetail; variant: ItemVariant }) {
  const narrow = useMediaQuery(NARROW);
  const actions = useItemActions(item);
  useRefreshPullRequestOnOpen(item);
  // A shared item that takes no writes now (a viewer, a removed member, the mesh off): every control
  // the server would refuse is hidden below, and one line says why
  const access = useSharedAccess(item.projectId, item.sharedId !== undefined);
  return (
    <ReadOnlyProvider value={access.why}>
      {narrow ? <Narrow item={item} actions={actions} access={access} /> : <Wide item={item} actions={actions} variant={variant} access={access} />}
    </ReadOnlyProvider>
  );
}
