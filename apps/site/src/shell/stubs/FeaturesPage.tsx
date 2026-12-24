import type { Locale } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { Slot } from '@/shell/Slot.tsx';

/** Stand-in for task `features`'s page (apps/site/src/features/): its route imports this until that task switches the import. */
export function FeaturesPage({ locale }: { locale: Locale }) {
  return (
    <Page locale={locale} route="features">
      <Slot locale={locale} owner="features" />
    </Page>
  );
}
