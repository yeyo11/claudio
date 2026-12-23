import type { HarnessApplicationState, HarnessMode } from '@claudio/shared';
import { CircleArrowUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@claudio/ui/components/controls';
import { Tag } from '@claudio/ui/components/ui';
import { STATE_TONE } from './model';

/** An application's state as a word with its mark: a colour alone never says it (design system §1) */
export function StateBadge({ state, version }: { state: HarnessApplicationState; version?: string | null }) {
  const { t } = useTranslation('harness');
  const label = t(`app.state.${state}`, { version: version ?? '' });
  return (
    <Tag tone={STATE_TONE[state]} icon={state === 'update-available' ? CircleArrowUp : undefined}>
      {label}
    </Tag>
  );
}

/** How a file belongs to its harness; the sentence is the tooltip, since the word alone is short */
export function ModeBadge({ mode }: { mode: HarnessMode }) {
  const { t } = useTranslation('harness');
  return (
    <Tooltip content={t(`review.mode.${mode}_tip`)} describe>
      <span className="h-mode">{t(`review.mode.${mode}`)}</span>
    </Tooltip>
  );
}
