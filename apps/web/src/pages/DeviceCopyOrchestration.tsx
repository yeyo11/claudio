import type { OrchestrationSummary, OrchestrationTaskSummary } from '@claudio/shared';
import { ChevronLeft, Pause, Power } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { FullText } from '@claudio/ui/components/FullText';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { ProgressBar } from '@claudio/ui/components/ProgressBar';
import { Empty, ErrorBox, PageHeader, Skeleton, usePageTitle } from '@claudio/ui/components/ui';
import { formatCost, timeAgo } from '@claudio/ui/lib/format';
import { ApiRequestError } from '../api';
import { BoardStatusBadge } from '../components/OrchestrationBoard';
import { useCopyErrorWords } from '../components/devices/ContinueHere';
import { MyDeviceMark } from '../components/devices/MyDeviceMark';
import { useCopyOrchestration } from '../lib/api/copies';
import { useDevicesOrchestrations } from '../lib/api/devices';
import { useMyDevices } from '../lib/api/me';
import { copyCode, staleProgress } from '../lib/copies-model';
import { useMinute } from '../lib/minute';
import { layerTasks, orchestrationProgress } from '../lib/orchestration-steps';

/*
 * An orchestration of a device that is off, as last seen (docs/plans/chats-across-devices.md, the
 * owner's answer 2): its board and nothing else. Nothing is live on it: a status that was running is
 * said in words with no spinner, and its tasks' chats do not open, since they live on the origin.
 */

/** A status as last seen: "Was running" in words for what was moving, the board's badge for the rest */
function LastStatus({ status }: { status: OrchestrationSummary['status'] | OrchestrationTaskSummary['status'] }) {
  const { t } = useTranslation('devices');
  if (status === 'running') {
    return (
      <span className="badge">
        <Pause {...ICON_SM} aria-hidden />
        {t('copies.list.wasRunning')}
      </span>
    );
  }
  return <BoardStatusBadge status={status} />;
}

function StaleTask({ task }: { task: OrchestrationTaskSummary }) {
  return (
    <article className="board-task copy-task" aria-label={task.name}>
      <h4 className="board-task-name">{task.name}</h4>
      <div className="copy-task-meta">
        <LastStatus status={task.status} />
        {task.costUsd > 0 && <span className="small muted tnum">{formatCost(task.costUsd)}</span>}
      </div>
    </article>
  );
}

/** The graph as last seen, stage by stage, read only */
export function StaleBoard({ orch }: { orch: OrchestrationSummary }) {
  const { t } = useTranslation(['devices', 'config', 'orchestration']);
  const boardId = useId();
  const layers = layerTasks(orch.tasks);
  if (layers.length === 0) return <p className="small muted">{t('copies.orchestration.noTasks')}</p>;
  return (
    <section className="board" tabIndex={0} aria-labelledby={boardId}>
      <h2 id={boardId} className="sr-only">
        {t('copies.orchestration.tasks')}
      </h2>
      <ol className="board-track">
        {layers.map((layer, level) => (
          <li key={level} className="board-col">
            <div className="board-col-head">
              <h3 className="board-col-title">{level === 0 ? t('config:detail.firstStage') : t('config:detail.stage', { n: level + 1 })}</h3>
              <span className="count tnum" aria-hidden>
                {layer.filter((task) => task.status === 'completed').length}/{layer.length}
              </span>
              <ProgressBar counts={staleProgress(orchestrationProgress(layer))} unit={t('orchestration:board.tasksUnit')} className="board-col-progress" />
            </div>
            {layer.map((task) => (
              <StaleTask key={task.id} task={task} />
            ))}
          </li>
        ))}
      </ol>
    </section>
  );
}

export function DeviceCopyOrchestration() {
  const { t } = useTranslation('devices');
  useMinute();
  const { device = '', id = '' } = useParams();
  const words = useCopyErrorWords();
  const orch = useCopyOrchestration(device, id);
  const devices = useMyDevices(true);
  const view = useDevicesOrchestrations(true);
  const known = view.data?.items.find((item) => item.device === device && item.orchestration.id === id)?.lastKnown;
  const name = devices.data?.find((d) => d.device === device)?.name ?? view.data?.devices.find((d) => d.device === device)?.name ?? t('copies.page.fallbackName');
  usePageTitle(orch.data?.name ?? t('copies.orchestration.noticeLead'));
  const back = (
    <Tooltip content={t('copies.page.backToOrchestrations')}>
      <Link to="/orchestration?devices=all" className="icon-btn chat-back" aria-label={t('copies.page.backToOrchestrations')}>
        <ChevronLeft {...ICON} />
      </Link>
    </Tooltip>
  );
  if (orch.isPending) {
    return (
      <div className="stack">
        <PageHeader title={t('copies.orchestration.noticeLead')} />
        <Skeleton rows={6} height={20} />
      </div>
    );
  }
  if (orch.error || !orch.data) {
    const missing = (orch.error instanceof ApiRequestError && orch.error.status === 404) || copyCode(orch.error) === 'copies.not-found' || copyCode(orch.error) === 'copies.no-device';
    return (
      <div className="stack">
        <PageHeader title={t('copies.orchestration.noticeLead')} />
        {missing ? <Empty illustration="not-found" title={t('copies.orchestration.notFound')} /> : <ErrorBox error={words(t('copies.orchestration.failed'), orch.error)} />}
      </div>
    );
  }
  const data = orch.data;
  const seen = known?.seenAtMs ?? devices.data?.find((d) => d.device === device)?.lastSeenMs ?? null;
  const status = known?.state ?? data.status;
  return (
    <div className="stack copy-orchestration" data-testid="copy-orchestration" data-device={device}>
      <header className="chat-head copy-head">
        {back}
        <div className="chat-heading">
          <FullText as="h1" className="chat-title ellipsis">
            {data.name}
          </FullText>
          <span className="chat-sub copy-sub">
            <LastStatus status={status} />
            <span className="copy-chip">
              <MyDeviceMark device={device} name={name} size={14} />
              <FullText className="ellipsis">{name}</FullText>
            </span>
            <span className="small muted copy-sub-when">{t('copies.orchestration.created', { when: timeAgo(data.createdAt) })}</span>
          </span>
        </div>
      </header>
      <div className="copy-notice" role="status" data-testid="copy-orchestration-notice">
        <Power {...ICON_SM} aria-hidden />
        <p>
          <strong>{t('copies.orchestration.noticeLead')}</strong> {t('copies.orchestration.notice', { name, when: seen ? timeAgo(seen) : '—' })}
        </p>
      </div>
      {data.objective && (
        <section className="stack copy-objective">
          <h2 className="section-title">{t('copies.orchestration.objective')}</h2>
          <p className="copy-objective-text">{data.objective}</p>
        </section>
      )}
      <StaleBoard orch={data} />
    </div>
  );
}
