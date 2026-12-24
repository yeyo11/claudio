import type { Locale } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { Slot } from '@/shell/Slot.tsx';

/** Stand-in for task `changelog`'s page (apps/site/src/changelog/): its route imports this until that task switches the import. */
export function ChangelogPage({ locale }: { locale: Locale }) {
  return (
    <Page locale={locale} route="changelog">
      <Slot locale={locale} owner="changelog" />
    </Page>
  );
}
