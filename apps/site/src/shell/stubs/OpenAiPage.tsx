import type { Locale } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { Slot } from '@/shell/Slot.tsx';

/** Stand-in for task `api`'s page (apps/site/src/api/): its route imports this until that task switches the import. */
export function OpenAiPage({ locale }: { locale: Locale }) {
  return (
    <Page locale={locale} route="openai">
      <Slot locale={locale} owner="api" />
    </Page>
  );
}
