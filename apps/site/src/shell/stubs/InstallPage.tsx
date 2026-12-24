import type { Locale } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { Slot } from '@/shell/Slot.tsx';

/** Stand-in for task `install`'s page (apps/site/src/install/): its route imports this until that task switches the import. */
export function InstallPage({ locale }: { locale: Locale }) {
  return (
    <Page locale={locale} route="install">
      <Slot locale={locale} owner="install" />
    </Page>
  );
}
