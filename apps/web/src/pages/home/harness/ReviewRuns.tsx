import type { HarnessExecutableItem, HarnessPlan } from '@claudio/shared';
import { ChevronLeft, ChevronRight, Code, Package, Terminal, Workflow, Zap, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Switch } from '@claudio/ui/components/controls';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { Tag } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { consentKey, groupItems, harnessName, itemGroup, itemSubject, shortHash, tally, type ItemGroupId } from './model';

const GROUP_ICON: Record<ItemGroupId, LucideIcon> = { machine: Zap, ci: Workflow, deps: Package };

type Kind = 'file' | 'ci' | 'section' | 'settings' | 'package-script' | 'dependency' | 'script' | 'create' | 'other';

/** The kinds the words know; anything else the engine adds later reads as plain "Runs" */
function kindOf(item: HarnessExecutableItem): Kind {
  switch (item.kind) {
    case 'file':
      return itemGroup(item) === 'ci' ? 'ci' : 'file';
    case 'section':
    case 'settings':
    case 'package-script':
    case 'dependency':
    case 'script':
    case 'create':
      return item.kind;
    default:
      return 'other';
  }
}

const iconOf = (item: HarnessExecutableItem): LucideIcon =>
  item.kind === 'dependency' ? Package : item.kind === 'script' || item.kind === 'create' || item.kind === 'package-script' ? Terminal : itemGroup(item) === 'ci' ? Workflow : item.kind === 'file' ? Zap : Code;

/**
 * Step 2, what runs and what it touches: every executable thing of the plan on its own, with the
 * exact text, why the harness says it is there and a switch of its own. Nothing is preselected and
 * there is no "accept all": a consent is an answer to one hash (docs/plans/harnesses.md §6.3).
 */
export function ReviewRuns({
  plan,
  accepted,
  onToggle,
  onBack,
  onNext,
  confirm,
  starter = false,
}: {
  plan: HarnessPlan;
  accepted: ReadonlySet<string>;
  onToggle: (item: HarnessExecutableItem, on: boolean) => void;
  onBack: () => void;
  onNext: () => void;
  /** Where the review ends on this step (a starter's has no third step): replaces the button to the next one */
  confirm?: ReactNode;
  /** A starter's plan: nothing is branched, the project is created */
  starter?: boolean;
}) {
  const { t } = useTranslation('harness');
  const count = tally(plan, accepted);
  const asking = plan.items.filter((item) => item.needsConsent);
  const settled = plan.items.filter((item) => !item.needsConsent);
  return (
    <div className="h-runs">
      <div className="h-runs-head">
        <div className="h-runs-text">
          <h2 className="h-runs-title">{t('review.runs.heading')}</h2>
          <p className="small muted">{t(starter ? 'review.runs.leadStarter' : 'review.runs.lead')}</p>
        </div>
        {count.asked > 0 && <span className="x-tally">{t('review.runs.tally', { done: formatNumber(count.accepted), total: formatNumber(count.asked) })}</span>}
      </div>
      {plan.items.length === 0 && (
        <div className="h-runs-empty">
          <strong>{t('review.runs.empty')}</strong>
          <span className="small muted">{t('review.runs.emptyHint')}</span>
        </div>
      )}
      {groupItems(asking).map((group) => (
        <ItemGroup key={group.id} id={group.id} items={group.items} plan={plan} accepted={accepted} onToggle={onToggle} starter={starter} />
      ))}
      {settled.length > 0 && (
        <div className="x-group">
          <div className="x-group-head">
            <h3 className="section-label">{t('review.runs.already')}</h3>
            <span className="count">{formatNumber(settled.length)}</span>
          </div>
          <p className="small muted x-group-hint">{t('review.runs.alreadyHint')}</p>
          {settled.map((item) => (
            <Item key={item.id} item={item} plan={plan} accepted={accepted} onToggle={onToggle} settled />
          ))}
        </div>
      )}
      <div className="h-runs-foot">
        <button type="button" className="btn btn-quiet" onClick={onBack}>
          <ChevronLeft {...ICON_SM} />
          {t('review.runs.back')}
        </button>
        {confirm ?? (
          <button type="button" className="btn" onClick={onNext}>
            {t('review.runs.next')}
            <ChevronRight {...ICON_SM} />
          </button>
        )}
      </div>
    </div>
  );
}

function ItemGroup({ id, items, plan, accepted, onToggle, starter }: { starter: boolean; id: ItemGroupId; items: HarnessExecutableItem[]; plan: HarnessPlan; accepted: ReadonlySet<string>; onToggle: (item: HarnessExecutableItem, on: boolean) => void }) {
  const { t } = useTranslation('harness');
  const Icon = GROUP_ICON[id];
  return (
    <div className="x-group">
      <div className="x-group-head">
        <Icon {...ICON_SM} className="h-faint" />
        <h3 className="section-label">{t(`review.runs.group.${id}`)}</h3>
        <span className="count">{formatNumber(items.length)}</span>
      </div>
      {items.map((item) => (
        <Item key={item.id} item={item} plan={plan} accepted={accepted} onToggle={onToggle} starter={starter} />
      ))}
    </div>
  );
}

/**
 * One executable item with its exact text and a switch of its own. The New project wizard shows the
 * starter's command with it before any plan exists, so the plan is only for the file an item is.
 */
export function Item({ item, plan, accepted, onToggle, settled = false, starter = false }: { starter?: boolean; item: HarnessExecutableItem; plan: HarnessPlan | null; accepted: ReadonlySet<string>; onToggle: (item: HarnessExecutableItem, on: boolean) => void; settled?: boolean }) {
  const { t } = useTranslation('harness');
  const Icon = iconOf(item);
  const on = settled || accepted.has(consentKey(item));
  const subject = itemSubject(item);
  const kind = kindOf(item);
  const fileTag = item.kind === 'file' ? plan?.files.find((f) => f.path === subject)?.status : undefined;
  // The starter's command is named by the harness, not by the folder it writes to
  const title = subject || item.id;
  return (
    <div className={`x-item${on ? ' on' : ''}`} data-item={item.id}>
      <span className="x-ico" aria-hidden>
        <Icon {...ICON} />
      </span>
      <div className="x-main">
        <span className="x-title">
          {item.kind === 'create' ? (
            <span className="x-subject">
              <Trans t={t} i18nKey="review.runs.createTitle" values={{ name: harnessName(item.harness) }} components={{ m: <span className="mono" /> }} />
            </span>
          ) : (
            <span className="mono x-subject">{title}</span>
          )}
          <Tag>{t(`review.runs.kind.${kind}`)}</Tag>
          {fileTag && <Tag>{fileTag === 'added' ? t('review.runs.tagNew') : t('review.runs.tagChanges')}</Tag>}
        </span>
        <p className="x-what">{t(`review.runs.what.${kind}`)}</p>
        <div className="x-cmd">{item.content}</div>
        {item.why && (
          <p className="x-why">
            <span className="who">{t('review.runs.why')}</span> {item.why}
          </p>
        )}
        <span className="x-facts">
          <span>
            <Trans t={t} i18nKey="review.runs.hash" values={{ hash: shortHash(item.hash) }} components={{ m: <span className="mono" /> }} />
          </span>
        </span>
      </div>
      {!settled && (
        <div className="x-side">
          <Switch checked={on} onChange={(value) => onToggle(item, value)} className="x-accept" aria-label={t('review.runs.switch', { title: item.kind === 'create' ? t('review.runs.createLabel', { name: harnessName(item.harness) }) : title })}>
            <span className="st">
              <span className={on ? 'is-off' : ''}>{t('review.runs.off')}</span>
              <span className={on ? '' : 'is-off'}>{t('review.runs.on')}</span>
            </span>
          </Switch>
          <span className="x-cons">{on ? t(starter && item.kind === 'create' ? 'review.runs.consYesCreate' : 'review.runs.consYes') : t(starter ? (item.kind === 'create' ? 'review.runs.consNoCreate' : 'review.runs.consNoStarter') : 'review.runs.consNo')}</span>
        </div>
      )}
    </div>
  );
}
