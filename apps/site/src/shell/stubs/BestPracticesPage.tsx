import type { Locale } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { Slot } from '@/shell/Slot.tsx';

/** Stand-in for task `guides`'s page (apps/site/src/guides/): its route imports this until that task switches the import. */
export function BestPracticesPage({ locale }: { locale: Locale }) {
  return (
    <Page locale={locale} route="bestPractices">
      <Slot locale={locale} owner="guides" />
    </Page>
  );
}
