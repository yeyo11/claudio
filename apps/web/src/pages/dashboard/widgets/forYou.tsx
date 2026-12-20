import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ICON_SM } from '@claudio/ui/components/icons';
import { formatNumber } from '@claudio/ui/lib/format';
import { useForYou } from '../../../lib/api/mesh-projects';
import { FOR_YOU_PATH } from '../../../lib/work-items';
import { ForYouRow } from '../../tasks/for-you/ForYouList';
import { inProjectOf } from '../../tasks/for-you/model';
import { configCount } from '../layout';
import type { WidgetProps } from '../registry';
import { WidgetCard } from '../WidgetCard';

/**
 * *For you* on Home (decision 7.1 A; the phone's Home too): the newest things that wait for the
 * person, each with its reason, and the count beside the heading (7.5 A). On a project's Home, that
 * project's only. Nothing at all while nothing waits: the grid drops the cell, and the Tasks tab
 * says the positive empty state.
 */
export function ForYouWidget({ project, title, id, config }: WidgetProps) {
  const { t } = useTranslation('mesh');
  // The same read as the Tasks tab's, so the two agree and share the cache
  const page = useForYou(50);
  const entries = inProjectOf(page.data?.entries ?? [], project?.id ?? null);
  const count = project ? entries.length : (page.data?.total ?? 0);
  if (entries.length === 0) return null;
  const shown = entries.slice(0, configCount(config, 'limit', 4));
  return (
    <WidgetCard
      id={id}
      title={title}
      className="rows-widget for-you-widget"
      aside={<span className="tnum">{formatNumber(count)}</span>}
      actions={
        <Link to={FOR_YOU_PATH} className="link-more">
          {t('forYou.seeAll')}
          <ChevronRight {...ICON_SM} />
        </Link>
      }
    >
      <ul className="for-you-list">
        {shown.map((entry) => (
          <ForYouRow key={entry.key} entry={entry} actions={false} />
        ))}
      </ul>
    </WidgetCard>
  );
}
