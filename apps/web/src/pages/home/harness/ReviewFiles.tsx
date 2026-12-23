import type { HarnessPlan, HarnessPlanFile } from '@claudio/shared';
import { ChevronDown, ChevronLeft, ChevronRight, Sparkle, Zap } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Counts } from '../../../components/changes/FileMap';
import { DiffView } from '../../../components/changes/DiffView';
import { PathLabel } from '../../../components/changes/PathLabel';
import { byTree, groupByDir, splitPath } from '../../../components/changes/review-model';
import { parseUnified } from '../../../lib/diff';
import { ICON_SM } from '@claudio/ui/components/icons';
import { FullText } from '@claudio/ui/components/FullText';
import { Segmented } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { LOCK_FILE } from './model';
import { ModeBadge } from './parts';

type DiffMode = 'reading' | 'unified';

const letterOf = (file: HarnessPlanFile): 'A' | 'D' | 'M' => (file.status === 'added' ? 'A' : file.status === 'deleted' ? 'D' : 'M');

/**
 * Step 1, what changes: the plan's files by directory with how each belongs to its harness, and one
 * file's diff drawn as the review of a change draws it. Reading is the default: the file as it will
 * be, what is removed folded into the pill on the rail (docs/design-system.md §5).
 */
export function ReviewFiles({
  plan,
  current,
  onSelect,
  phone,
  onNext,
  stale,
}: {
  plan: HarnessPlan;
  /** The file open, a path of the plan; null on a phone shows the list alone */
  current: string | null;
  onSelect: (path: string | null) => void;
  phone: boolean;
  onNext: () => void;
  stale: boolean;
}) {
  const { t } = useTranslation('harness');
  const [mode, setMode] = useState<DiffMode>('reading');
  const file = plan.files.find((f) => f.path === current) ?? (phone ? null : (plan.files[0] ?? null));
  const map = <PlanFileMap plan={plan} current={file?.path ?? null} onSelect={onSelect} />;

  if (phone && !file) return <div className="h-phone-files">{map}</div>;
  return (
    <div className={`changes-body h-files${stale ? ' is-stale' : ''}`}>
      {!phone && map}
      {file ? (
        <PlanDiff key={file.path} file={file} mode={mode} onMode={setMode} phone={phone} onBack={phone ? () => onSelect(null) : undefined} onNext={onNext} />
      ) : (
        <section className="changes-pane">
          <p className="changes-pane-state muted">{plan.files.length === 0 ? t('review.files.none') : t('review.diff.pick')}</p>
        </section>
      )}
    </div>
  );
}

function PlanFileMap({ plan, current, onSelect }: { plan: HarnessPlan; current: string | null; onSelect: (path: string) => void }) {
  const { t } = useTranslation('harness');
  const runs = plan.files.filter((f) => f.executable).length;
  // By directory, the root's files first, so a directory is one heading however the engine ordered them
  const groups = useMemo(() => groupByDir([...plan.files].sort((a, b) => byTree(a.path, b.path))), [plan.files]);
  return (
    <aside className="changes-map" aria-label={t('review.files.label')}>
      <div className="changes-map-head">
        <span className="section-label">{t('review.files.title')}</span>
        <span className="count">{formatNumber(plan.files.length)}</span>
        {runs > 0 && (
          <span className="changes-seen-of h-runs-count">
            <Zap {...ICON_SM} />
            {t('review.files.runs', { count: runs, n: formatNumber(runs) })}
          </span>
        )}
      </div>
      <nav className="changes-tree" aria-label={t('review.files.label')}>
        {groups.map((group) => (
          <div key={group.dir || '.'} role="group" aria-label={group.dir || t('review.files.root')}>
            <div className="changes-dir" aria-hidden>
              <ChevronDown size={12} strokeWidth={1.75} />
              <FullText className="h-cut">{group.dir || t('review.files.root')}</FullText>
            </div>
            {group.files.map((file) => {
              const letter = letterOf(file);
              const isCurrent = file.path === current;
              return (
                <button key={file.path} type="button" className={`changes-file${isCurrent ? ' is-current' : ''}`} aria-current={isCurrent ? 'true' : undefined} onClick={() => onSelect(file.path)}>
                  <span className={`changes-st is-${letter.toLowerCase()}`} aria-hidden>
                    {letter}
                  </span>
                  <span className="changes-file-main">
                    <FullText className="changes-file-name h-cut">{splitPath(file.path).name}</FullText>
                    {file.executable && (
                      <>
                        <Zap {...ICON_SM} className="h-run-mark" />
                        <span className="sr-only">{t('review.files.runsMark')}</span>
                      </>
                    )}
                  </span>
                  <span className="changes-file-end">
                    {file.mode && <ModeBadge mode={file.mode} />}
                    <Counts additions={file.additions} deletions={file.deletions} binary={file.binary} />
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      {plan.warnings.length > 0 && (
        <div className="h-map-foot">
          {plan.warnings.map((warning) => (
            <span key={warning} className="small muted">
              {warning}
            </span>
          ))}
        </div>
      )}
    </aside>
  );
}

function PlanDiff({ file, mode, onMode, phone, onBack, onNext }: { file: HarnessPlanFile; mode: DiffMode; onMode: (mode: DiffMode) => void; phone: boolean; onBack: (() => void) | undefined; onNext: () => void }) {
  const { t } = useTranslation(['harness', 'changes']);
  const parsed = useMemo(() => parseUnified(file.diff), [file.diff]);
  const scroller = useRef<HTMLDivElement>(null);
  const note = file.path === LOCK_FILE || file.mode === null ? t('review.note.lock') : t(`review.note.${file.mode}`);
  const textual = !file.binary && file.diff.length > 0;
  return (
    <section className="changes-pane" aria-label={file.path}>
      <div className="changes-file-head">
        {onBack && (
          <button type="button" className="icon-btn" aria-label={t('review.files.title')} onClick={onBack}>
            <ChevronLeft {...ICON_SM} />
          </button>
        )}
        <PathLabel path={file.path} />
        {file.mode && <ModeBadge mode={file.mode} />}
        <Counts additions={file.additions} deletions={file.deletions} binary={file.binary} />
        {textual && (
          <>
            <span className="changes-sep" aria-hidden />
            <Segmented
              value={mode}
              options={(['reading', 'unified'] as const).map((m) => ({ value: m, label: t(`changes:mode.${m}`) }))}
              onChange={onMode}
              label={t('changes:mode.label')}
            />
          </>
        )}
      </div>
      <div className="h-note">
        <Sparkle {...ICON_SM} className="h-note-mark" fill="currentColor" />
        <span className="h-note-text">{note}</span>
        {file.executable && (
          <span className="h-note-runs">
            <Zap {...ICON_SM} />
            {t('review.files.runsHere')}
          </span>
        )}
      </div>
      <div className="changes-diff-box">
        <div className="changes-diff-scroll" ref={scroller} data-scroll-root>
          <div className="changes-diff-content">
            {file.binary ? (
              <p className="changes-diff-note">{t('review.diff.binary')}</p>
            ) : (
              <DiffView diff={parsed} mode={mode} path={file.path} wrap={phone} scrollRef={scroller} />
            )}
          </div>
        </div>
      </div>
      <div className="h-pane-foot">
        <span className="small muted h-pane-hint">{mode === 'reading' && textual && !phone ? t('review.diff.foot') : ''}</span>
        <button type="button" className="btn" onClick={onNext}>
          {t('review.diff.next')}
          <ChevronRight {...ICON_SM} />
        </button>
      </div>
    </section>
  );
}
