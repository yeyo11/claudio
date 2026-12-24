import type { HarnessVersion } from '@claudio/shared';
import { Clock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ICON_SM } from '@claudio/ui/components/icons';
import { formatDate } from '@claudio/ui/lib/format';

/**
 * Said wherever a version that still waits is on screen: the wait delays applying it by itself, and
 * from here on using it is the person naming it, so it says until when and what naming it means.
 */
export function WaitingNotice({ version }: { version: HarnessVersion }) {
  const { t } = useTranslation('harnessLibrary');
  return (
    <div className="alert alert-warn" role="status">
      <Clock {...ICON_SM} className="alert-icon" />
      <span className="alert-body">
        <strong>{t('waiting.title')}</strong> {t('waiting.text', { version: version.version, date: formatDate(version.offeredAt) })}
      </span>
    </div>
  );
}
